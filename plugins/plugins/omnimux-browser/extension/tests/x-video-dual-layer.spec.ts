// @vitest-environment jsdom
/**
 * Unit and seeded property tests for dual-layer X/Twitter video resolution:
 *   - Layer 1: passive GraphQL/SSR extraction into `#omnimux-x-video-cache`
 *     (zero external calls, strict tweetId ownership, multi-video & quote isolation).
 *   - Layer 2: background worker fallback (`FxTwitter` primary, `syndication` secondary)
 *     when the page cache is missing or only holds HLS.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MediaActionBridge,
  type ActionTransport,
  type WorkstationResult,
} from '../src/content/media-hover/actions.ts'
import { hoverCopy } from '../src/content/media-hover/copy.ts'
import { RUNTIME_MESSAGE } from '../src/content/media-hover/messages.ts'
import type { HoveredMedia } from '../src/content/media-hover/types.ts'
import {
  pickXVideoVariant,
  xVariantsOfTweetResult,
} from '../src/content/media-hover/video-source.ts'
import {
  X_PAGE_VIDEO_CACHE_ID,
  extractXVideosFromGraphqlPayload,
  mergeXVideoCache,
  readPageXVideoCache,
  xVariantsFromPageCache,
  type CachedXVideoEntry,
} from '../src/content/media-hover/x-page-video-cache.ts'
import {
  createXVariantLookup,
  normalizeFxTwitterToTweetResult,
} from '../src/background/x-video-variants.ts'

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
    width: 255,
    height: 417,
    naturalWidth: 1080,
    naturalHeight: 1760,
    alt: '视频素材',
    capturedAt: 1_700_000_000_000,
    sourceKind: 'poster',
    attachable: true,
    ...overrides,
  }
}

function mountPageCache(entries: readonly CachedXVideoEntry[]): void {
  const existing = document.getElementById(X_PAGE_VIDEO_CACHE_ID)
  existing?.remove()
  const script = document.createElement('script')
  script.type = 'application/json'
  script.id = X_PAGE_VIDEO_CACHE_ID
  script.textContent = JSON.stringify(entries)
  document.head.appendChild(script)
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

describe('Layer 1: X GraphQL/SSR passive video extraction & cache', () => {
  it('tracks tweet rest_id (never user rest_id or media id_str) and isolates quoted tweets', () => {
    const outerTweetId = '2138900532614115427'
    const outerUserId = '1242459581592281094'
    const quotedTweetId = '2132534213522149429'
    const quotedUserId = '1669276256000000000'
    const leftMediaId = '2138889708461584384'
    const rightMediaId = '2138889708478287872'
    const quotedMediaId = '2132529510406909953'

    const graphqlPayload = {
      data: {
        home: {
          home_timeline_urt: {
            instructions: [{
              entries: [{
                content: {
                  itemContent: {
                    tweet_results: {
                      result: {
                        __typename: 'Tweet',
                        rest_id: outerTweetId,
                        core: {
                          user_results: {
                            result: {
                              __typename: 'User',
                              rest_id: outerUserId,
                            },
                          },
                        },
                        legacy: {
                          full_text: 'side-by-side comparison',
                          extended_entities: {
                            media: [
                              {
                                id_str: leftMediaId,
                                media_url_https: `https://pbs.twimg.com/amplify_video_thumb/${leftMediaId}/img/aLM9uNRX9lpmlNTZ.jpg`,
                                type: 'video',
                                video_info: {
                                  variants: [
                                    { content_type: 'application/x-mpegURL', url: `https://video.twimg.com/amplify_video/${leftMediaId}/pl/m.m3u8` },
                                    { bitrate: 632_000, content_type: 'video/mp4', url: `https://video.twimg.com/amplify_video/${leftMediaId}/vid/avc1/320x520/low.mp4?tag=29` },
                                    { bitrate: 10_368_000, content_type: 'video/mp4', url: `https://video.twimg.com/amplify_video/${leftMediaId}/vid/avc1/1080x1760/ItkQdpusbYJZxOgF.mp4?tag=29` },
                                  ],
                                },
                              },
                              {
                                id_str: rightMediaId,
                                media_url_https: `https://pbs.twimg.com/amplify_video_thumb/${rightMediaId}/img/ENJPs5HeCXh5xmDF.jpg`,
                                type: 'video',
                                video_info: {
                                  variants: [
                                    { bitrate: 10_368_000, content_type: 'video/mp4', url: `https://video.twimg.com/amplify_video/${rightMediaId}/vid/avc1/1080x1760/cyFCZJvaX8UnmhLp.mp4?tag=29` },
                                  ],
                                },
                              },
                            ],
                          },
                        },
                        quoted_status_result: {
                          result: {
                            __typename: 'Tweet',
                            rest_id: quotedTweetId,
                            core: { user_results: { result: { __typename: 'User', rest_id: quotedUserId } } },
                            legacy: {
                              full_text: 'quoted clip',
                              extended_entities: {
                                media: [{
                                  id_str: quotedMediaId,
                                  media_url_https: 'https://pbs.twimg.com/media/HZhJMW5W0AAMiv2.jpg',
                                  type: 'video',
                                  video_info: {
                                    variants: [
                                      { bitrate: 10_368_000, content_type: 'video/mp4', url: `https://video.twimg.com/amplify_video/${quotedMediaId}/vid/avc1/1920x1080/I4th_NbDC8D9ehaF.mp4?tag=29` },
                                    ],
                                  },
                                }],
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              }],
            }],
          },
        },
      },
    }

    const entries = extractXVideosFromGraphqlPayload(graphqlPayload)
    expect(entries).toHaveLength(3)
    expect(entries[0]).toMatchObject({ tweetId: outerTweetId, mediaId: leftMediaId })
    expect(entries[1]).toMatchObject({ tweetId: outerTweetId, mediaId: rightMediaId })
    expect(entries[2]).toMatchObject({ tweetId: quotedTweetId, mediaId: quotedMediaId })
    // User rest_ids must never leak into tweetId.
    expect(entries.some((e) => e.tweetId === outerUserId || e.tweetId === quotedUserId)).toBe(false)
  })

  it('extracts videos from SSR data-graphql-request-stream shape and resolves side-by-side videos with zero worker variant requests', async () => {
    const tweetId = '2138900532614115427'
    const leftId = '2138889708461584384'
    const rightId = '2138889708478287872'
    const leftLivePoster = `https://pbs.twimg.com/amplify_video_thumb/${leftId}/img/aLM9uNRX9lpmlNTZ?format=webp&name=medium`
    const rightLivePoster = `https://pbs.twimg.com/amplify_video_thumb/${rightId}/img/ENJPs5HeCXh5xmDF?format=webp&name=medium`
    const leftMp4 = `https://video.twimg.com/amplify_video/${leftId}/vid/avc1/1080x1760/ItkQdpusbYJZxOgF.mp4?tag=29`
    const rightMp4 = `https://video.twimg.com/amplify_video/${rightId}/vid/avc1/1080x1760/cyFCZJvaX8UnmhLp.mp4?tag=29`

    const ssrChunk = [{
      kind: 1,
      requestId: 4,
      result: {
        data: {
          tweet: {
            __typename: 'Tweet',
            rest_id: tweetId,
            legacy: {
              full_text: 'two videos',
              extended_entities: {
                media: [
                  {
                    id_str: leftId,
                    media_url_https: `https://pbs.twimg.com/amplify_video_thumb/${leftId}/img/aLM9uNRX9lpmlNTZ.jpg`,
                    video_info: {
                      variants: [
                        { bitrate: 632_000, content_type: 'video/mp4', url: `https://video.twimg.com/amplify_video/${leftId}/vid/avc1/320x520/low.mp4` },
                        { bitrate: 10_368_000, content_type: 'video/mp4', url: leftMp4 },
                      ],
                    },
                  },
                  {
                    id_str: rightId,
                    media_url_https: `https://pbs.twimg.com/amplify_video_thumb/${rightId}/img/ENJPs5HeCXh5xmDF.jpg`,
                    video_info: {
                      variants: [
                        { bitrate: 10_368_000, content_type: 'video/mp4', url: rightMp4 },
                      ],
                    },
                  },
                ],
              },
            },
          },
        },
      },
    }]

    mountPageCache(extractXVideosFromGraphqlPayload(ssrChunk))

    document.body.innerHTML = `
      <div role="article">
        <article role="none">
          <a href="/tivollem/status/${tweetId}">19h</a>
          <video id="left-video" src="blob:https://x.com/left" poster="${leftLivePoster}"></video>
          <video id="right-video" src="blob:https://x.com/right" poster="${rightLivePoster}"></video>
        </article>
      </div>
    `
    const leftVideo = document.getElementById('left-video')!
    const rightVideo = document.getElementById('right-video')!

    const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
      if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
        return { ok: false, error: { code: 'fetch-failed' } }
      }
      return { ok: true, downloadId: 501 }
    })

    const bridge = new MediaActionBridge(makeTransport(postToBackground))
    const leftOutcome = await bridge.downloadMedia(
      makeVideoPayload({ src: leftLivePoster, pageUrl: 'https://x.com/tivollem' }),
      leftVideo,
    )
    const rightOutcome = await bridge.downloadMedia(
      makeVideoPayload({ src: rightLivePoster, pageUrl: 'https://x.com/tivollem' }),
      rightVideo,
    )

    expect(leftOutcome.ok).toBe(true)
    expect(rightOutcome.ok).toBe(true)
    // Layer 1 satisfied both videos directly — zero calls to DSH_X_VIDEO_VARIANTS!
    expect(postToBackground).not.toHaveBeenCalledWith(expect.objectContaining({
      type: RUNTIME_MESSAGE.xVideoVariants,
    }))
    expect(postToBackground).toHaveBeenNthCalledWith(1, {
      type: RUNTIME_MESSAGE.mediaDownload,
      request: expect.objectContaining({
        url: leftMp4,
        filename: `x-${tweetId}-1080x1760.mp4`,
        type: 'video',
      }),
    })
    expect(postToBackground).toHaveBeenNthCalledWith(2, {
      type: RUNTIME_MESSAGE.mediaDownload,
      request: expect.objectContaining({
        url: rightMp4,
        filename: `x-${tweetId}-1080x1760.mp4`,
        type: 'video',
      }),
    })
  })

  it('bounds cache size with LRU eviction and drops malformed entries safely', () => {
    const a: CachedXVideoEntry = { tweetId: '111111111111111111', poster: 'https://pbs.twimg.com/a.jpg', variants: [{ url: 'https://video.twimg.com/a.mp4', contentType: 'video/mp4', bitrate: 100 }] }
    const b: CachedXVideoEntry = { tweetId: '222222222222222222', poster: 'https://pbs.twimg.com/b.jpg', variants: [{ url: 'https://video.twimg.com/b.mp4', contentType: 'video/mp4', bitrate: 100 }] }
    const c: CachedXVideoEntry = { tweetId: '333333333333333333', poster: 'https://pbs.twimg.com/c.jpg', variants: [{ url: 'https://video.twimg.com/c.mp4', contentType: 'video/mp4', bitrate: 100 }] }

    const merged = mergeXVideoCache([a, b], [a, c], 2)
    expect(merged.map((entry) => entry.tweetId)).toEqual(['111111111111111111', '333333333333333333'])

    const bad = document.createElement('script')
    bad.type = 'application/json'
    bad.id = X_PAGE_VIDEO_CACHE_ID
    bad.textContent = '{not-json'
    document.head.appendChild(bad)
    expect(readPageXVideoCache(document)).toEqual([])

    bad.textContent = JSON.stringify([
      a,
      { tweetId: 'bad', poster: 'http://insecure', variants: [{ url: 'javascript:alert(1)', contentType: 'video/mp4', bitrate: 1 }] },
    ])
    expect(readPageXVideoCache(document)).toEqual([a])
  })

  it('falls back to Layer 2 worker lookup when page cache is empty or only holds HLS', async () => {
    const tweetId = '2138900532614115427'
    const mediaId = '2138889708461584384'
    const poster = `https://pbs.twimg.com/amplify_video_thumb/${mediaId}/img/a?format=webp&name=medium`
    const mp4 = `https://video.twimg.com/amplify_video/${mediaId}/vid/avc1/1080x1760/best.mp4`

    mountPageCache([{
      tweetId,
      mediaId,
      poster: `https://pbs.twimg.com/amplify_video_thumb/${mediaId}/img/a.jpg`,
      variants: [{ url: `https://video.twimg.com/amplify_video/${mediaId}/pl/m.m3u8`, contentType: 'application/x-mpegURL', bitrate: 0 }],
    }])

    document.body.innerHTML = `
      <article role="none">
        <a href="/tivollem/status/${tweetId}">1h</a>
        <video src="blob:https://x.com/hls" poster="${poster}"></video>
      </article>
    `
    const video = document.querySelector('video')!
    const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
      if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
        return {
          ok: true,
          result: normalizeFxTwitterToTweetResult({
            code: 200,
            tweet: {
              id: tweetId,
              media: {
                all: [{
                  id: mediaId,
                  type: 'video',
                  thumbnail_url: `https://pbs.twimg.com/amplify_video_thumb/${mediaId}/img/a.jpg`,
                  variants: [{ url: mp4, content_type: 'video/mp4', bitrate: 10_368_000 }],
                }],
              },
            },
          }, tweetId),
        }
      }
      return { ok: true, downloadId: 777 }
    })

    const bridge = new MediaActionBridge(makeTransport(postToBackground))
    const outcome = await bridge.downloadMedia(makeVideoPayload({ src: poster, pageUrl: 'https://x.com/home' }), video)
    expect(outcome.ok).toBe(true)
    expect(postToBackground).toHaveBeenNthCalledWith(1, {
      type: RUNTIME_MESSAGE.xVideoVariants,
      tweetId,
    })
    expect(postToBackground).toHaveBeenNthCalledWith(2, {
      type: RUNTIME_MESSAGE.mediaDownload,
      request: expect.objectContaining({ url: mp4, type: 'video' }),
    })
  })

  it('never returns a conflicting video from page cache when media id disagrees', () => {
    const entries: CachedXVideoEntry[] = [{
      tweetId: '2138900532614115427',
      mediaId: '2138889708461584384',
      poster: 'https://pbs.twimg.com/amplify_video_thumb/2138889708461584384/img/a.jpg',
      variants: [{ url: 'https://video.twimg.com/amplify_video/2138889708461584384/vid/avc1/1080x1760/a.mp4', contentType: 'video/mp4', bitrate: 1000 }],
    }]
    expect(xVariantsFromPageCache(
      entries,
      '2138900532614115427',
      'https://pbs.twimg.com/amplify_video_thumb/2138889708478287872/img/b?format=webp&name=medium',
    )).toEqual([])
  })

  it('matches media_id in xVariantsOfTweetResult when custom poster format diverges', () => {
    const mediaId = '2138889708478287872'
    const payload = {
      mediaDetails: [
        {
          id_str: '2138889708461584384',
          media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/2138889708461584384/img/left.jpg',
          video_info: { variants: [{ url: 'https://video.twimg.com/amplify_video/2138889708461584384/vid/avc1/1080x1760/left.mp4', content_type: 'video/mp4', bitrate: 1000 }] },
        },
        {
          id_str: mediaId,
          media_url_https: 'https://pbs.twimg.com/media/DifferentCustomCover.jpg',
          video_info: { variants: [{ url: `https://video.twimg.com/amplify_video/${mediaId}/vid/avc1/1080x1760/right.mp4`, content_type: 'video/mp4', bitrate: 2000 }] },
        },
      ],
    }
    const chosen = pickXVideoVariant(
      xVariantsOfTweetResult(payload, `https://pbs.twimg.com/amplify_video_thumb/${mediaId}/img/ENJPs5HeCXh5xmDF?format=webp&name=medium`),
    )
    expect(chosen?.url).toBe(`https://video.twimg.com/amplify_video/${mediaId}/vid/avc1/1080x1760/right.mp4`)
  })
})

describe('Property: dual-layer X video resolution holds across 24 seeded cases (seed: 20270102)', () => {
  it('resolves exact target MP4 without cross-video contamination when syndication returns 403', async () => {
    const rng = mulberry32(20270102)
    for (let i = 0; i < 24; i += 1) {
      const mode = i % 3 // 0: Layer 1 GraphQL, 1: Layer 2 FxTwitter (syndication 403), 2: Layer 2 HLS cache fallback
      const tweetId = seededDigits(rng, 19)
      const userId = seededDigits(rng, 18)
      const targetMediaId = seededDigits(rng, 19)
      const decoyMediaId = seededDigits(rng, 19)
      const customPoster = i % 2 === 1
      const targetPoster = customPoster
        ? `https://pbs.twimg.com/media/Target${i}?format=webp&name=medium`
        : `https://pbs.twimg.com/amplify_video_thumb/${targetMediaId}/img/t${i}?format=webp&name=medium`
      const targetCanonPoster = customPoster
        ? `https://pbs.twimg.com/media/Target${i}.jpg`
        : `https://pbs.twimg.com/amplify_video_thumb/${targetMediaId}/img/t${i}.jpg`
      const decoyPoster = `https://pbs.twimg.com/amplify_video_thumb/${decoyMediaId}/img/d${i}.jpg`
      const targetMp4 = `https://video.twimg.com/amplify_video/${targetMediaId}/vid/avc1/1080x1760/t${i}.mp4`
      const decoyMp4 = `https://video.twimg.com/amplify_video/${decoyMediaId}/vid/avc1/1080x1760/d${i}.mp4`

      document.head.innerHTML = ''
      document.body.innerHTML = `
        <article role="none">
          <a href="/creator/status/${tweetId}">now</a>
          <video id="target" src="blob:https://x.com/t-${i}" poster="${targetPoster}"></video>
        </article>
      `
      const video = document.getElementById('target')!

      if (mode === 0) {
        const payload = {
          __typename: 'Tweet',
          rest_id: tweetId,
          core: { user_results: { result: { __typename: 'User', rest_id: userId } } },
          legacy: {
            full_text: `seeded ${i}`,
            extended_entities: {
              media: [
                {
                  id_str: decoyMediaId,
                  media_url_https: decoyPoster,
                  video_info: { variants: [{ bitrate: 10_000_000, content_type: 'video/mp4', url: decoyMp4 }] },
                },
                {
                  id_str: targetMediaId,
                  media_url_https: targetCanonPoster,
                  video_info: {
                    variants: [
                      { content_type: 'application/x-mpegURL', url: `https://video.twimg.com/amplify_video/${targetMediaId}/pl/m.m3u8` },
                      { bitrate: 500_000, content_type: 'video/mp4', url: `https://video.twimg.com/amplify_video/${targetMediaId}/vid/avc1/320x520/low.mp4` },
                      { bitrate: 10_000_000, content_type: 'video/mp4', url: targetMp4 },
                    ],
                  },
                },
              ],
            },
          },
        }
        mountPageCache(extractXVideosFromGraphqlPayload(payload))
      } else if (mode === 2) {
        mountPageCache([{
          tweetId,
          mediaId: targetMediaId,
          poster: targetCanonPoster,
          variants: [{ url: `https://video.twimg.com/amplify_video/${targetMediaId}/pl/m.m3u8`, contentType: 'application/x-mpegURL', bitrate: 0 }],
        }])
      }

      const lookup = createXVariantLookup({
        fetch: (async (url: string) => {
          if (url.startsWith('https://cdn.syndication.twimg.com/')) {
            return new Response(JSON.stringify({ error: 'Forbidden.' }), { status: 403 })
          }
          if (url === `https://api.fxtwitter.com/i/status/${tweetId}`) {
            return new Response(JSON.stringify({
              code: 200,
              tweet: {
                id: tweetId,
                media: {
                  all: [
                    {
                      id: decoyMediaId,
                      type: 'video',
                      thumbnail_url: decoyPoster,
                      variants: [{ url: decoyMp4, content_type: 'video/mp4', bitrate: 10_000_000 }],
                    },
                    {
                      id: targetMediaId,
                      type: 'video',
                      thumbnail_url: targetCanonPoster,
                      variants: [
                        { url: `https://video.twimg.com/amplify_video/${targetMediaId}/pl/m.m3u8`, content_type: 'application/x-mpegURL', bitrate: 0 },
                        { url: targetMp4, content_type: 'video/mp4', bitrate: 10_000_000 },
                      ],
                    },
                  ],
                },
              },
            }), { status: 200 })
          }
          return new Response('{}', { status: 404 })
        }) as typeof fetch,
      })

      const postToBackground = vi.fn(async (message: Record<string, unknown>) => {
        if (message.type === RUNTIME_MESSAGE.xVideoVariants) {
          return lookup(message.tweetId)
        }
        return { ok: true, downloadId: 2000 + i }
      })

      const bridge = new MediaActionBridge(makeTransport(postToBackground))
      const outcome = await bridge.downloadMedia(makeVideoPayload({ src: targetPoster, pageUrl: 'https://x.com/home' }), video)
      expect(outcome.ok, `run=${i} mode=${mode}`).toBe(true)
      if (mode === 0) {
        expect(postToBackground, `Layer 1 skips worker lookup on run=${i}`).not.toHaveBeenCalledWith(
          expect.objectContaining({ type: RUNTIME_MESSAGE.xVideoVariants }),
        )
      }
      expect(postToBackground).toHaveBeenCalledWith({
        type: RUNTIME_MESSAGE.mediaDownload,
        request: expect.objectContaining({
          url: targetMp4,
          filename: `x-${tweetId}-1080x1760.mp4`,
          type: 'video',
        }),
      })
    }
  })
})
