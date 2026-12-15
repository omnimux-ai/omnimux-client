// @vitest-environment jsdom
/**
 * Regression & property tests for X/Twitter list-page video downloads.
 *
 * Covers the real X web markup where timeline cards render `<div role="article">`
 * + `<article role="none">` (without `data-testid="tweet"`), embedded quote
 * cards (`[data-slot="embedded-tweet-frame"]` with `data-href`), extensionless
 * `?format=jpg&name=medium` poster URLs vs `.jpg` syndication `media_url_https`,
 * custom `/media/` video thumbnails, and live `anchorElement` disambiguation.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MediaActionBridge,
  type ActionTransport,
  type WorkstationResult,
} from '../src/content/media-hover/actions.ts'
import { hoverCopy } from '../src/content/media-hover/copy.ts'
import {
  isXVideoPayload,
  mediaElementFor,
  planMediaDownload,
  xTweetIdForDownload,
} from '../src/content/media-hover/download-plan.ts'
import { RUNTIME_MESSAGE } from '../src/content/media-hover/messages.ts'
import { findMediaElement, mediaKindOf, normalizeMedia } from '../src/content/media-hover/payload.ts'
import type { HoveredMedia } from '../src/content/media-hover/types.ts'
import {
  pickXVideoVariant,
  resolveSyncVideoCandidates,
  xTweetIdOf,
  xVariantsOfTweetResult,
} from '../src/content/media-hover/video-source.ts'

function makeTransport(
  postToBackground: (message: Record<string, unknown>) => Promise<unknown>,
): ActionTransport {
  return {
    sidePanelState: async () => 'inactive',
    deliverToWorkstation: vi.fn(async (): Promise<WorkstationResult> => 'unavailable'),
    postToBackground,
    copy: () => hoverCopy('zh'),
  }
}

function makeVideoPayload(overrides: Partial<HoveredMedia> & { src: string; pageUrl: string }): HoveredMedia {
  return {
    id: `video:${overrides.src}`,
    type: 'video',
    previewSrc: overrides.src,
    pageTitle: 'X',
    width: 518,
    height: 291,
    naturalWidth: 1080,
    naturalHeight: 1440,
    alt: '视频素材',
    capturedAt: 1_700_000_000_000,
    sourceKind: 'poster',
    attachable: true,
    ...overrides,
  }
}

function makeMp4(mediaId: string, resolution: string, name: string): string {
  return `https://video.twimg.com/amplify_video/${mediaId}/vid/avc1/${resolution}/${name}.mp4`
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function seededDigits(rng: () => number, length: number): string {
  let out = String(1 + Math.floor(rng() * 8))
  for (let i = 1; i < length; i += 1) {
    out += String(Math.floor(rng() * 10))
  }
  return out
}

afterEach(() => {
  document.body.innerHTML = ''
  document.head.innerHTML = ''
})

describe('X list-page video download without data-testid="tweet"', () => {
  const TWEET_ID = '2132701294515425760'
  const MEDIA_ID = '2132700063009054720'
  const LIVE_POSTER = `https://pbs.twimg.com/amplify_video_thumb/${MEDIA_ID}/img/7kfQkH77WrMKC9Wy?format=jpg&name=medium`
  const SYNDICATION_POSTER = `https://pbs.twimg.com/amplify_video_thumb/${MEDIA_ID}/img/7kfQkH77WrMKC9Wy.jpg`
  const MP4_480 = makeMp4(MEDIA_ID, '480x640', 'J0KHdTgpsT77ICk0')
  const MP4_1080 = makeMp4(MEDIA_ID, '1080x1440', 'C9BW_L_qc0m-pf85')

  it('resolves the tweet id and downloads mp4 from a modern X timeline card (<article role="none">)', async () => {
    document.body.innerHTML = `
      <div role="article" tabindex="0">
        <article class="flex flex-col gap-1" role="none">
          <a href="/author/status/${TWEET_ID}">4小时</a>
          <div role="group" aria-label="视频">
            <video src="blob:https://x.com/3d0390c0-d8ec-4539-b95b-451090d40670" poster="${LIVE_POSTER}"></video>
          </div>
        </article>
      </div>
    `
    const video = document.querySelector('video')!
    const payload = makeVideoPayload({ src: LIVE_POSTER, pageUrl: 'https://x.com/author' })

    expect(xTweetIdOf(video, 'https://x.com/author')).toBe(TWEET_ID)
    expect(isXVideoPayload(payload, video)).toBe(true)

    const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
      if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
        return {
          ok: true,
          result: {
            mediaDetails: [{
              type: 'video',
              media_url_https: SYNDICATION_POSTER,
              video_info: {
                variants: [
                  { content_type: 'application/x-mpegURL', url: `https://video.twimg.com/amplify_video/${MEDIA_ID}/pl/master.m3u8` },
                  { bitrate: 950_000, content_type: 'video/mp4', url: MP4_480 },
                  { bitrate: 10_368_000, content_type: 'video/mp4', url: MP4_1080 },
                ],
              },
            }],
          },
        }
      }
      return { ok: true, downloadId: 101 }
    })

    const bridge = new MediaActionBridge(makeTransport(postToBackground))
    const outcome = await bridge.downloadMedia(payload)

    expect(outcome).toEqual({
      ok: true,
      status: 'downloading',
      message: hoverCopy('zh').done.download,
    })
    expect(postToBackground).toHaveBeenNthCalledWith(1, {
      type: RUNTIME_MESSAGE.xVideoVariants,
      tweetId: TWEET_ID,
    })
    expect(postToBackground).toHaveBeenNthCalledWith(2, {
      type: RUNTIME_MESSAGE.mediaDownload,
      request: {
        url: MP4_1080,
        filename: `x-${TWEET_ID}-1080x1440.mp4`,
        pageUrl: 'https://x.com/author',
        pageTitle: 'X',
        type: 'video',
      },
    })
  })

  it('matches extensionless ?format=jpg poster against .jpg syndication media_url_https in multi-video tweets', () => {
    const secondMediaId = '2132700063009054799'
    const secondPoster = `https://pbs.twimg.com/amplify_video_thumb/${secondMediaId}/img/SecondThumb.jpg`
    const secondMp4 = makeMp4(secondMediaId, '1280x720', 'second')

    const multiVideoPayload = {
      mediaDetails: [
        {
          type: 'video',
          media_url_https: secondPoster,
          video_info: { variants: [{ bitrate: 2_176_000, content_type: 'video/mp4', url: secondMp4 }] },
        },
        {
          type: 'video',
          media_url_https: SYNDICATION_POSTER,
          video_info: { variants: [{ bitrate: 10_368_000, content_type: 'video/mp4', url: MP4_1080 }] },
        },
      ],
    }

    const chosen = pickXVideoVariant(xVariantsOfTweetResult(multiVideoPayload, LIVE_POSTER))
    expect(chosen?.url).toBe(MP4_1080)
  })

  it('supports quoted-tweet videos with custom /media/ posters and isolates outer vs quoted tweet ids', async () => {
    const outerId = '2132760816336379999'
    const quotedId = '2132534213522149429'
    const quotedMediaId = '2132529510406909953'
    const customPosterLive = 'https://pbs.twimg.com/media/HZhJMW5W0AAMiv2?format=jpg&name=medium'
    const customPosterSyndication = 'https://pbs.twimg.com/media/HZhJMW5W0AAMiv2.jpg'
    const quotedMp4 = makeMp4(quotedMediaId, '1920x1080', 'I4th_NbDC8D9ehaF')

    document.body.innerHTML = `
      <div role="article" tabindex="0">
        <article class="flex flex-col gap-1" role="none">
          <div data-slot="embedded-tweet-frame" role="link" data-href="/quoted/status/${quotedId}">
            <a href="/quoted/status/${quotedId}"></a>
            <article>
              <div role="group" aria-label="视频">
                <video id="quoted-video" src="blob:https://x.com/53a93be4" poster="${customPosterLive}"></video>
                <img id="quoted-poster-img" src="${customPosterLive}">
              </div>
            </article>
          </div>
          <a href="/author/status/${outerId}">20分钟</a>
          <video id="outer-video" src="blob:https://x.com/outer" poster="https://pbs.twimg.com/amplify_video_thumb/2132693456913072128/img/outer?format=jpg&name=medium"></video>
        </article>
      </div>
    `
    const quotedVideo = document.getElementById('quoted-video') as HTMLVideoElement
    const quotedPosterImg = document.getElementById('quoted-poster-img') as HTMLImageElement
    const outerVideo = document.getElementById('outer-video') as HTMLVideoElement

    // Pointing at the overlay poster <img> on a custom /media/ thumbnail video resolves to the <video>.
    expect(findMediaElement(quotedPosterImg)).toBe(quotedVideo)
    // Quoted video resolves quotedId; outer video skips nested embedded-tweet-frame and resolves outerId.
    expect(xTweetIdOf(quotedVideo, 'https://x.com/author')).toBe(quotedId)
    expect(xTweetIdOf(outerVideo, 'https://x.com/author')).toBe(outerId)

    const payload = normalizeMedia(quotedVideo, 'video', 'https://x.com/author', { pageUrl: 'https://x.com/author' })
    expect(payload).not.toBeNull()
    expect(isXVideoPayload(payload!, quotedVideo)).toBe(true)

    const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
      if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
        return {
          ok: true,
          result: {
            mediaDetails: [{
              type: 'video',
              media_url_https: customPosterSyndication,
              video_info: {
                variants: [{ bitrate: 10_368_000, content_type: 'video/mp4', url: quotedMp4 }],
              },
            }],
          },
        }
      }
      return { ok: true, downloadId: 202 }
    })

    const bridge = new MediaActionBridge(makeTransport(postToBackground))
    const outcome = await bridge.downloadMedia(payload!, quotedVideo)

    expect(outcome.ok).toBe(true)
    expect(postToBackground).toHaveBeenNthCalledWith(1, {
      type: RUNTIME_MESSAGE.xVideoVariants,
      tweetId: quotedId,
    })
    expect(postToBackground).toHaveBeenNthCalledWith(2, {
      type: RUNTIME_MESSAGE.mediaDownload,
      request: expect.objectContaining({
        url: quotedMp4,
        filename: `x-${quotedId}-1920x1080.mp4`,
        type: 'video',
      }),
    })
  })

  it('never steals the outer tweet or page status id when an embedded quote card lacks a status link', () => {
    const outerId = '2132760816336379999'
    document.body.innerHTML = `
      <div role="article" tabindex="0">
        <article role="none">
          <a href="/author/status/${outerId}">20分钟</a>
          <div data-slot="embedded-tweet-frame" role="link">
            <article>
              <video id="broken-quote-video" src="blob:https://x.com/x" poster="${LIVE_POSTER}"></video>
            </article>
          </div>
        </article>
      </div>
    `
    const brokenVideo = document.getElementById('broken-quote-video')!
    const payload = makeVideoPayload({
      src: LIVE_POSTER,
      pageUrl: `https://x.com/author/status/${outerId}`,
    })

    expect(xTweetIdOf(brokenVideo, payload.pageUrl)).toBeNull()
    expect(xTweetIdForDownload(payload, brokenVideo)).toBeNull()
    expect(isXVideoPayload(payload, brokenVideo)).toBe(false)
  })

  it('uses the live anchorElement when two timeline cards share the exact same video poster', async () => {
    const sharedPoster = 'https://pbs.twimg.com/amplify_video_thumb/2132684996897042432/img/oYRAP9rSD3IElSyh?format=jpg&name=medium'
    const firstCardId = '2132695916348051490'
    const secondCardId = '2132688835054354440'
    const mp4 = makeMp4('2132684996897042432', '1920x1072', 'FDs6j-cgr0edy9CO')

    document.body.innerHTML = `
      <article role="none">
        <a href="/author/status/${firstCardId}">4小时</a>
        <video id="first-video" src="blob:https://x.com/1" poster="${sharedPoster}"></video>
      </article>
      <article role="none">
        <a href="/author/status/${secondCardId}">5小时</a>
        <video id="second-video" src="blob:https://x.com/2" poster="${sharedPoster}"></video>
      </article>
    `
    const secondVideo = document.getElementById('second-video')!
    const payload = makeVideoPayload({ src: sharedPoster, pageUrl: 'https://x.com/author' })

    const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
      if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
        return {
          ok: true,
          result: {
            mediaDetails: [{
              type: 'video',
              media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/2132684996897042432/img/oYRAP9rSD3IElSyh.jpg',
              video_info: { variants: [{ bitrate: 10_368_000, content_type: 'video/mp4', url: mp4 }] },
            }],
          },
        }
      }
      return { ok: true, downloadId: 303 }
    })

    const bridge = new MediaActionBridge(makeTransport(postToBackground))
    const outcome = await bridge.downloadMedia(payload, secondVideo)

    expect(outcome.ok).toBe(true)
    expect(postToBackground).toHaveBeenNthCalledWith(1, {
      type: RUNTIME_MESSAGE.xVideoVariants,
      tweetId: secondCardId,
    })
  })

  it('never treats a poster <img> src as a downloadable mp4 when syndication fails', async () => {
    document.body.innerHTML = `
      <article role="none">
        <a href="/author/status/${TWEET_ID}">4小时</a>
        <img id="poster-only" src="${LIVE_POSTER}" width="518" height="291">
      </article>
    `
    const posterImg = document.getElementById('poster-only')!
    const payload = makeVideoPayload({ src: LIVE_POSTER, pageUrl: 'https://x.com/home' })

    expect(resolveSyncVideoCandidates(posterImg, 'https://x.com/home', [])).toEqual([])
    expect(planMediaDownload({
      payload,
      pageUrl: 'https://x.com/home',
      element: posterImg,
      variants: [],
      entryNames: [],
    })).toEqual({ ok: false, reason: 'video-unavailable' })

    const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
      if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
        return { ok: false, error: { code: 'fetch-failed' } }
      }
      return { ok: true, downloadId: 999 }
    })
    const bridge = new MediaActionBridge(makeTransport(postToBackground))
    const outcome = await bridge.downloadMedia(payload, posterImg)

    expect(outcome.ok).toBe(false)
    expect(outcome.message).toBe(hoverCopy('zh').downloadUnavailable)
    expect(postToBackground).toHaveBeenCalledTimes(1)
    expect(postToBackground).toHaveBeenCalledWith({
      type: RUNTIME_MESSAGE.xVideoVariants,
      tweetId: TWEET_ID,
    })
  })

  it('resolves exact poster matches inside quoted_tweet.mediaDetails without falling back to outer video', () => {
    const outerPoster = 'https://pbs.twimg.com/amplify_video_thumb/2132693456913072128/img/outer.jpg'
    const quotedPoster = 'https://pbs.twimg.com/amplify_video_thumb/2132684996897042432/img/quoted.jpg'
    const outerMp4 = makeMp4('2132693456913072128', '1920x1072', 'outer')
    const quotedMp4 = makeMp4('2132684996897042432', '1920x1072', 'quoted')

    const payload = {
      mediaDetails: [{
        type: 'video',
        media_url_https: outerPoster,
        video_info: { variants: [{ bitrate: 10_368_000, content_type: 'video/mp4', url: outerMp4 }] },
      }],
      quoted_tweet: {
        id_str: '2132688835054354440',
        mediaDetails: [{
          type: 'video',
          media_url_https: quotedPoster,
          video_info: { variants: [{ bitrate: 10_368_000, content_type: 'video/mp4', url: quotedMp4 }] },
        }],
      },
    }

    const quotedLivePoster = 'https://pbs.twimg.com/amplify_video_thumb/2132684996897042432/img/quoted?format=jpg&name=medium'
    expect(pickXVideoVariant(xVariantsOfTweetResult(payload, quotedLivePoster))?.url).toBe(quotedMp4)
  })

  it('matches live elements in mediaElementFor even when poster query params changed between hover and click', () => {
    const hoverPoster = `https://pbs.twimg.com/amplify_video_thumb/${MEDIA_ID}/img/7kfQkH77WrMKC9Wy?format=jpg&name=small`
    document.body.innerHTML = `<video poster="${LIVE_POSTER}" src="blob:https://x.com/1"></video>`
    const video = document.querySelector('video')!
    const payload = makeVideoPayload({ src: hoverPoster, pageUrl: 'https://x.com/home' })

    expect(mediaElementFor(payload, document)).toBe(video)
  })

  it('isolates nested [role="article"] containers and matches posterVideoOf across query variants', () => {
    const outerId = '2132760816336379999'
    const innerId = '2132534213522149429'
    const smallCustomPoster = 'https://pbs.twimg.com/media/HZhJMW5W0AAMiv2?format=jpg&name=small'
    const mediumCustomPoster = 'https://pbs.twimg.com/media/HZhJMW5W0AAMiv2?format=jpg&name=medium'

    document.body.innerHTML = `
      <div role="article" tabindex="0">
        <div role="article" tabindex="0">
          <a href="/quoted/status/${innerId}">15h</a>
          <article>
            <video id="nested-role-video" src="blob:https://x.com/nested" poster="${mediumCustomPoster}"></video>
            <img id="nested-role-img" src="${smallCustomPoster}">
          </article>
        </div>
        <a href="/author/status/${outerId}">20m</a>
        <video id="outer-role-video" src="blob:https://x.com/outer" poster="${LIVE_POSTER}"></video>
        <div role="article" tabindex="0">
          <article>
            <video id="unlinked-nested-role-video" src="blob:https://x.com/unlinked" poster="${LIVE_POSTER}"></video>
          </article>
        </div>
      </div>
    `

    const nestedVideo = document.getElementById('nested-role-video')!
    const nestedImg = document.getElementById('nested-role-img')!
    const outerVideo = document.getElementById('outer-role-video')!
    const unlinkedNestedVideo = document.getElementById('unlinked-nested-role-video')!

    expect(findMediaElement(nestedImg)).toBe(nestedVideo)
    expect(xTweetIdOf(nestedVideo, 'https://x.com/home')).toBe(innerId)
    expect(xTweetIdOf(outerVideo, 'https://x.com/home')).toBe(outerId)
    expect(xTweetIdOf(unlinkedNestedVideo, `https://x.com/author/status/${outerId}`)).toBeNull()
  })

  it('promotes a poster <img> found via siblingMediaOf inside a separate click-catcher wrapper to its <video>', () => {
    const quotedId = '2132534213522149429'
    const customPoster = 'https://pbs.twimg.com/media/HZhJMW5W0AAMiv2?format=jpg&name=medium'
    document.body.innerHTML = `
      <div role="article" tabindex="0">
        <article role="none">
          <a href="/author/status/2132760816336379999">20m</a>
          <div data-slot="embedded-tweet-frame" role="link" data-href="/quoted/status/${quotedId}">
            <article>
              <div role="group" aria-label="视频">
                <div class="player-shell">
                  <video id="real-video" src="blob:https://x.com/7220e784" poster="${customPoster}" width="516" height="290"></video>
                  <div data-slot="xds-context-menu-trigger">
                    <button id="play-catcher" type="button" aria-label="播放"></button>
                    <div>
                      <img id="overlay-poster" alt="视频缩略图" src="${customPoster}" width="516" height="290">
                    </div>
                  </div>
                </div>
              </div>
            </article>
          </div>
        </article>
      </div>
    `
    const rect = { left: 100, top: 100, right: 616, bottom: 390, width: 516, height: 290, x: 100, y: 100, toJSON: () => ({}) } as DOMRect
    const video = document.getElementById('real-video') as HTMLVideoElement
    const playCatcher = document.getElementById('play-catcher')!
    const overlayPoster = document.getElementById('overlay-poster') as HTMLImageElement
    for (const el of [video, playCatcher, overlayPoster]) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect)
    }

    const hit = findMediaElement(playCatcher, { x: 220, y: 220 })
    expect(hit).toBe(video)
    expect(mediaKindOf(hit!)).toBe('video')
    expect(xTweetIdOf(hit!, 'https://x.com/author')).toBe(quotedId)
  })
})

describe('Property: X list-page video download holds across generated DOM/URL/poster shapes (seed: 20261215)', () => {
  type ContainerKind =
    | 'new-article'
    | 'legacy-testid-article'
    | 'role-article-sibling-link'
    | 'embedded-quote-data-href'
    | 'embedded-quote-anchor-only'
    | 'direct-grid-link'

  const CONTAINER_KINDS: readonly ContainerKind[] = [
    'new-article',
    'legacy-testid-article',
    'role-article-sibling-link',
    'embedded-quote-data-href',
    'embedded-quote-anchor-only',
    'direct-grid-link',
  ]

  const LIST_URLS = [
    'https://x.com/home',
    'https://x.com/author',
    'https://x.com/author/media',
    'https://x.com/search?q=video',
    'https://twitter.com/home',
  ] as const

  const ID_LENGTHS = [18, 19, 20] as const
  const POSTER_MODES = ['amplify-query', 'ext-jpg', 'custom-media-query'] as const

  it('resolves the owning tweet id and dispatches the best mp4 across 36 seeded timeline variations', async () => {
    const rng = mulberry32(20261215)

    for (let run = 0; run < 36; run += 1) {
      const containerKind = CONTAINER_KINDS[run % CONTAINER_KINDS.length]!
      const listUrl = LIST_URLS[run % LIST_URLS.length]!
      const idLen = ID_LENGTHS[run % ID_LENGTHS.length]!
      const posterMode = POSTER_MODES[Math.floor(run / CONTAINER_KINDS.length) % POSTER_MODES.length]!
      const asPosterImg = run % 4 === 3 && posterMode !== 'custom-media-query'

      const targetTweetId = seededDigits(rng, idLen)
      const decoyOuterId = seededDigits(rng, idLen)
      const targetMediaId = seededDigits(rng, 19)
      const decoyMediaId = seededDigits(rng, 19)

      const livePoster = posterMode === 'amplify-query'
        ? `https://pbs.twimg.com/amplify_video_thumb/${targetMediaId}/img/Clip${run}?format=jpg&name=medium`
        : posterMode === 'ext-jpg'
          ? `https://pbs.twimg.com/ext_tw_video_thumb/${targetMediaId}/pu/img/Clip${run}.jpg`
          : `https://pbs.twimg.com/media/CustomThumb${run}?format=jpg&name=small`

      const syndicationPoster = posterMode === 'amplify-query'
        ? `https://pbs.twimg.com/amplify_video_thumb/${targetMediaId}/img/Clip${run}.jpg`
        : posterMode === 'ext-jpg'
          ? `https://pbs.twimg.com/ext_tw_video_thumb/${targetMediaId}/pu/img/Clip${run}.jpg`
          : `https://pbs.twimg.com/media/CustomThumb${run}.jpg`

      const decoyPoster = `https://pbs.twimg.com/amplify_video_thumb/${decoyMediaId}/img/Decoy${run}.jpg`
      const expectedMp4 = makeMp4(targetMediaId, '1920x1080', `best${run}`)
      const lowMp4 = makeMp4(targetMediaId, '640x360', `low${run}`)
      const decoyMp4 = makeMp4(decoyMediaId, '1920x1080', `decoy${run}`)

      const mediaMarkup = asPosterImg
        ? `<img id="target-media" src="${livePoster}" width="520" height="292">`
        : `<video id="target-media" src="blob:https://x.com/run-${run}" poster="${livePoster}"></video>`

      if (containerKind === 'new-article') {
        document.body.innerHTML = `
          <div role="article" tabindex="0">
            <article class="flex flex-col gap-1" role="none">
              <a href="/author/status/${targetTweetId}">2h</a>
              ${mediaMarkup}
            </article>
          </div>
        `
      } else if (containerKind === 'legacy-testid-article') {
        document.body.innerHTML = `
          <article data-testid="tweet">
            <a href="/author/status/${targetTweetId}">2h</a>
            ${mediaMarkup}
          </article>
        `
      } else if (containerKind === 'role-article-sibling-link') {
        document.body.innerHTML = `
          <div role="article" tabindex="0">
            <a href="/author/status/${targetTweetId}">2h</a>
            <article role="none">${mediaMarkup}</article>
          </div>
        `
      } else if (containerKind === 'embedded-quote-data-href') {
        document.body.innerHTML = `
          <div role="article" tabindex="0">
            <article role="none">
              <a href="/outer/status/${decoyOuterId}">1h</a>
              <div data-slot="embedded-tweet-frame" role="link" data-href="/quoted/status/${targetTweetId}">
                <article>${mediaMarkup}</article>
              </div>
            </article>
          </div>
        `
      } else if (containerKind === 'embedded-quote-anchor-only') {
        document.body.innerHTML = `
          <div role="article" tabindex="0">
            <article role="none">
              <a href="/outer/status/${decoyOuterId}">1h</a>
              <div data-slot="embedded-tweet-frame" role="link">
                <a href="/quoted/status/${targetTweetId}"></a>
                <article>${mediaMarkup}</article>
              </div>
            </article>
          </div>
        `
      } else {
        document.body.innerHTML = `
          <div>
            <a href="/author/status/${targetTweetId}/video/1">${mediaMarkup}</a>
          </div>
        `
      }

      const targetElement = document.getElementById('target-media')!
      const payload = makeVideoPayload({ src: livePoster, pageUrl: listUrl })

      const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
        if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
          return {
            ok: true,
            result: {
              mediaDetails: [
                {
                  type: 'video',
                  media_url_https: decoyPoster,
                  video_info: { variants: [{ bitrate: 10_368_000, content_type: 'video/mp4', url: decoyMp4 }] },
                },
                {
                  type: 'video',
                  media_url_https: syndicationPoster,
                  video_info: {
                    variants: [
                      { content_type: 'application/x-mpegURL', url: `https://video.twimg.com/amplify_video/${targetMediaId}/pl/m.m3u8` },
                      { bitrate: 832_000, content_type: 'video/mp4', url: lowMp4 },
                      { bitrate: 10_368_000, content_type: 'video/mp4', url: expectedMp4 },
                    ],
                  },
                },
              ],
            },
          }
        }
        return { ok: true, downloadId: 1000 + run }
      })

      const bridge = new MediaActionBridge(makeTransport(postToBackground))
      const outcome = await bridge.downloadMedia(payload, targetElement)

      expect(outcome.ok, `run=${run} kind=${containerKind} poster=${posterMode}`).toBe(true)
      expect(postToBackground).toHaveBeenNthCalledWith(1, {
        type: RUNTIME_MESSAGE.xVideoVariants,
        tweetId: targetTweetId,
      })
      expect(postToBackground).toHaveBeenNthCalledWith(2, {
        type: RUNTIME_MESSAGE.mediaDownload,
        request: {
          url: expectedMp4,
          filename: `x-${targetTweetId}-1920x1080.mp4`,
          pageUrl: listUrl,
          pageTitle: 'X',
          type: 'video',
        },
      })
    }
  })
})
