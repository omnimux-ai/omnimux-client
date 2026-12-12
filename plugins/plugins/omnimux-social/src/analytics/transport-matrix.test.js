import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { createDirectTransportRegistry, extractBalancedJsonObject } from './direct-http.js'
import { parseYouTubePayloads } from './collectors/youtube.js'
import {
  buildTransportMatrix,
  resolveTransport,
  shouldFallbackToBrowser,
} from './transport-matrix.js'

describe('transport-matrix and direct-http tier', () => {
  it('resolves built-in hybrid direct_http for YouTube target operations and browser for unadapted platforms', () => {
    const registry = createDirectTransportRegistry()

    const ytPost = resolveTransport({ platform: 'youtube', operation: 'target_post', directRegistry: registry })
    assert.equal(ytPost.effectiveMode, 'hybrid')
    assert.equal(ytPost.directFirst, true)
    assert.equal(ytPost.opensBrowser, true)

    const ttSync = resolveTransport({ platform: 'tiktok', operation: 'analytics_sync', directRegistry: registry })
    assert.equal(ttSync.effectiveMode, 'browser')
    assert.equal(ttSync.directFirst, false)

    const xProfile = resolveTransport({ platform: 'x', operation: 'target_profile', directRegistry: registry })
    assert.equal(xProfile.effectiveMode, 'browser')

    // Missing adapter under explicit `api` mode degrades cleanly to `unavailable`
    const xApiOnly = resolveTransport({
      config: { collectionTransportModes: { x: 'api' } },
      platform: 'x',
      operation: 'target_profile',
      directRegistry: registry,
    })
    assert.equal(xApiOnly.effectiveMode, 'unavailable')
    assert.equal(xApiOnly.opensBrowser, false)
  })

  it('refuses browser fallback on auth, WAF, or risk outcomes while permitting compat fallback under hybrid', () => {
    const hybrid = resolveTransport({
      platform: 'youtube',
      operation: 'target_post',
      directRegistry: createDirectTransportRegistry(),
    })

    assert.equal(shouldFallbackToBrowser(hybrid, { ok: false, status: 'needs_human_auth', reasonCode: 'needs_human_auth' }), false)
    assert.equal(shouldFallbackToBrowser(hybrid, { ok: false, status: 'skipped_risk', reasonCode: 'circuit-open' }), false)
    assert.equal(shouldFallbackToBrowser(hybrid, { ok: false, status: 'failed', reasonCode: 'risk-blocked' }), false)
    assert.equal(shouldFallbackToBrowser(hybrid, { ok: false, status: 'failed', reasonCode: 'no_analytics_payload' }), true)
    assert.equal(shouldFallbackToBrowser(hybrid, { ok: false, status: 'failed', reasonCode: 'direct_http_network_error' }), true)
  })

  it('parses modern YouTube lockupViewModel and pageHeaderRenderer stats cleanly', () => {
    const parsed = parseYouTubePayloads([], {
      header: {
        pageHeaderRenderer: {
          pageTitle: 'YouTube',
          content: {
            pageHeaderViewModel: {
              title: { dynamicTextViewModel: { text: { content: 'YouTube' } } },
              metadata: {
                contentMetadataViewModel: {
                  metadataRows: [
                    {
                      metadataParts: [
                        { text: { content: '@YouTube' } },
                        {
                          text: { content: '46.9M1.7K' },
                          accessibilityLabel: '46.9 million subscribers, 1.7K videos',
                        },
                      ],
                    },
                  ],
                },
              },
            },
          },
        },
      },
      contents: {
        grid: [
          {
            lockupViewModel: {
              contentId: 'YSLgx38227U',
              contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
              contentImage: {
                thumbnailViewModel: {
                  image: {
                    sources: [{ url: 'https://i.ytimg.com/vi/YSLgx38227U/hq720.jpg', width: 720, height: 404 }],
                  },
                  overlays: [
                    {
                      thumbnailBottomOverlayViewModel: {
                        badges: [{ thumbnailBadgeViewModel: { text: '1:13' } }],
                      },
                    },
                  ],
                },
              },
              metadata: {
                lockupMetadataViewModel: {
                  title: { content: 'Creator Showcase' },
                  metadata: {
                    contentMetadataViewModel: {
                      metadataRows: [
                        {
                          metadataParts: [
                            { text: { content: '56K' }, accessibilityLabel: '56 thousand views' },
                          ],
                        },
                      ],
                    },
                  },
                },
              },
            },
          },
        ],
      },
    }, { target: { handle: '@YouTube', profileUrl: 'https://www.youtube.com/@YouTube/videos' } })

    assert.equal(parsed.profileInfo.nickname, 'YouTube')
    assert.equal(parsed.profileInfo.handle, '@YouTube')
    assert.equal(parsed.profileStats.followerCount, 46_900_000)
    assert.equal(parsed.profileStats.worksCount, 1_700)
    assert.equal(parsed.items.length, 1)
    assert.equal(parsed.items[0].itemId, 'YSLgx38227U')
    assert.equal(parsed.items[0].title, 'Creator Showcase')
    assert.equal(parsed.items[0].duration, 73)
    assert.equal(parsed.items[0].viewCount, 56_000)
  })

  it('collects YouTube post and channel via direct_http without launching any browser and halts cleanly on LOGIN_REQUIRED', async () => {
    const channelJson = {
      metadata: {
        channelMetadataRenderer: {
          title: 'Demo Channel',
          description: 'Clean room test channel',
          externalId: 'UC1234567890123456789012',
          channelUrl: 'https://www.youtube.com/channel/UC1234567890123456789012',
        },
      },
      contents: [
        {
          lockupViewModel: {
            contentId: 'jNQXAC9IVRw',
            contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
            metadata: {
              lockupMetadataViewModel: {
                title: { content: 'Me at the zoo' },
                metadata: {
                  contentMetadataViewModel: {
                    metadataRows: [{ metadataParts: [{ text: { content: '1.2M' }, accessibilityLabel: '1.2 million views' }] }],
                  },
                },
              },
            },
          },
        },
      ],
    }
    const playerJson = {
      playabilityStatus: { status: 'OK' },
      videoDetails: {
        videoId: 'jNQXAC9IVRw',
        title: 'Me at the zoo',
        shortDescription: 'First YouTube video',
        author: 'jawed',
        lengthSeconds: '19',
        viewCount: '450964879',
        thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg' }] },
      },
    }

    const fetchStub = async (url) => {
      if (String(url).includes('/watch?v=jNQXAC9IVRw')) {
        return {
          ok: true,
          status: 200,
          url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
          headers: new Headers({ 'content-length': '2000' }),
          text: async () => `<html><head><title>Me at the zoo - YouTube</title></head><body><script>var ytInitialPlayerResponse = ${JSON.stringify(playerJson)};</script></body></html>`,
        }
      }
      if (String(url).includes('/watch?v=blocked12345')) {
        const gated = { playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in to confirm you’re not a bot' } }
        return {
          ok: true,
          status: 200,
          url: 'https://www.youtube.com/watch?v=blocked12345',
          headers: new Headers({ 'content-length': '500' }),
          text: async () => `<html><body><script>var ytInitialPlayerResponse = ${JSON.stringify(gated)};</script></body></html>`,
        }
      }
      return {
        ok: true,
        status: 200,
        url: 'https://www.youtube.com/@demo/videos',
        headers: new Headers({ 'content-length': '2000' }),
        text: async () => `<html><body><script>var ytInitialData = ${JSON.stringify(channelJson)};</script></body></html>`,
      }
    }

    const registry = createDirectTransportRegistry({ fetchImpl: fetchStub })
    const yt = registry.get('youtube')

    const postRes = await yt.collectPost({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' })
    assert.equal(postRes.ok, true)
    assert.equal(postRes.source, 'direct_http')
    assert.equal(postRes.data.title, 'Me at the zoo')
    assert.equal(postRes.data.author.name, 'jawed')
    assert.equal(postRes.data.stats.views, 450964879)

    const profRes = await yt.collectProfile({
      target: { handle: 'demo', profileUrl: 'https://www.youtube.com/@demo/videos' },
    })
    assert.equal(profRes.ok, true)
    assert.equal(profRes.source, 'direct_http')
    assert.equal(profRes.profileInfo.nickname, 'Demo Channel')
    assert.equal(profRes.items.length, 1)

    const gatedRes = await yt.collectPost({ url: 'https://www.youtube.com/watch?v=blocked12345' })
    assert.equal(gatedRes.ok, false)
    assert.equal(gatedRes.status, 'needs_human_auth')
  })

  it('extracts balanced JSON containing braces inside string literals without truncating', () => {
    const html = '<script>var ytInitialData = {"title":"{hello \\"world\\"}","n":42};var x=1;</script>'
    const parsed = extractBalancedJsonObject(html, 'var ytInitialData =')
    assert.deepEqual(parsed, { title: '{hello "world"}', n: 42 })
  })

  it('builds a redacted transport matrix and detects shared profiles/proxies without exposing secrets', () => {
    const matrix = buildTransportMatrix({
      config: { residentSessions: true, sessionIdleSeconds: 1800, maxLiveProfiles: 4 },
      accounts: [
        { id: 'acc_1', platform: 'tiktok', handle: '@a', profileId: 'p1', proxyId: 'px1', loginState: 'logged_in' },
        { id: 'acc_2', platform: 'tiktok', handle: '@b', profileId: 'p1', proxyId: 'px1', loginState: 'logged_in' },
      ],
      profiles: [{ id: 'p1', proxy_id: 'px1' }],
      proxies: [{ id: 'px1', host: '1.2.3.4', port: 1234, username: 'u', password: 'secret-password' }],
      directRegistry: createDirectTransportRegistry(),
    })

    assert.equal(matrix.ok, true)
    assert.equal(matrix.accounts.length, 2)
    assert.equal(matrix.accounts[0].profileIsolated, false)
    assert.equal(matrix.accounts[0].networkIsolated, false)
    assert.equal(JSON.stringify(matrix).includes('secret-password'), false)
  })

  it('normalizes bare YouTube channel roots to /videos and maps Google auth redirects to needs_human_auth', async () => {
    const requestedUrls = []
    const fetchStub = async (url) => {
      requestedUrls.push(String(url))
      if (String(url).includes('missing_auth')) {
        return {
          ok: true,
          status: 200,
          url: 'https://accounts.google.com/v3/signin/identifier?continue=https://www.youtube.com/',
          headers: new Headers(),
          text: async () => '<html><title>Sign in - Google Accounts</title><body>Sign in</body></html>',
        }
      }
      return {
        ok: true,
        status: 200,
        url: String(url),
        headers: new Headers(),
        text: async () => `<html><body><script>var ytInitialData = ${JSON.stringify({
          header: {
            pageHeaderRenderer: {
              pageTitle: 'Bare Channel',
              content: {
                pageHeaderViewModel: {
                  title: { dynamicTextViewModel: { text: { content: 'Bare Channel' } } },
                },
              },
            },
          },
          contents: [],
        })};</script></body></html>`,
      }
    }

    const yt = createDirectTransportRegistry({ fetchImpl: fetchStub }).get('youtube')
    const res = await yt.collectProfile({
      target: { handle: 'barechan', profileUrl: 'https://www.youtube.com/@barechan' },
    })
    assert.equal(res.ok, true)
    assert.equal(requestedUrls[0], 'https://www.youtube.com/@barechan/videos')

    const authRedirect = await yt.collectProfile({
      target: { handle: 'missing_auth', profileUrl: 'https://www.youtube.com/@missing_auth' },
    })
    assert.equal(authRedirect.ok, false)
    assert.equal(authRedirect.status, 'needs_human_auth')
    assert.equal(authRedirect.reasonCode, 'needs_human_auth')
  })

  it('enforces manual redirect validation per hop, rejects non-443 ports, pins DNS IPs, and blocks private DNS answers', async () => {
    const contactedUrls = []
    const fetchWithPrivateRedirect = async (url, init) => {
      assert.equal(init.redirect, 'manual')
      contactedUrls.push(String(url))
      return {
        ok: false,
        status: 302,
        headers: new Headers({ location: 'https://169.254.169.254/latest/meta-data/' }),
        body: { cancel: async () => {} },
      }
    }

    const ytRedirect = createDirectTransportRegistry({ fetchImpl: fetchWithPrivateRedirect }).get('youtube')
    const redirectOutcome = await ytRedirect.collectPost({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' })
    assert.equal(redirectOutcome.ok, false)
    assert.equal(redirectOutcome.reasonCode, 'invalid-input')
    assert.deepEqual(contactedUrls, ['https://www.youtube.com/watch?v=jNQXAC9IVRw'], 'must refuse 302 redirect target BEFORE fetching it')

    // Non-443 port rejected without fetching
    const portOutcome = await ytRedirect.collectPost({ url: 'https://www.youtube.com:8443/watch?v=jNQXAC9IVRw' })
    assert.equal(portOutcome.ok, false)
    assert.equal(portOutcome.reasonCode, 'invalid-input')
    assert.equal(contactedUrls.length, 1)

    // Fail-closed DNS validation: private/loopback/IPv6 answers never touch socket requestImpl
    let socketCalls = 0
    const ytPoisonDns = createDirectTransportRegistry({
      fetchImpl: undefined,
      resolver: async () => [{ address: '127.0.0.1', family: 4 }],
      requestImpl: () => {
        socketCalls += 1
        throw new Error('socket must not open for private DNS answer')
      },
    }).get('youtube')
    const dnsOutcome = await ytPoisonDns.collectPost({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' })
    assert.equal(dnsOutcome.ok, false)
    assert.equal(dnsOutcome.reasonCode, 'invalid-input')
    assert.equal(socketCalls, 0)

    // Pinned IP transport succeeds cleanly using verified DNS address
    const pinnedRequests = []
    const ytPinned = createDirectTransportRegistry({
      fetchImpl: undefined,
      resolver: async () => [{ address: '142.250.190.78', family: 4 }],
      requestImpl: (url, opts, onRes) => {
        const fakeListeners = {}
        const req = {
          on(ev, cb) { fakeListeners[ev] = cb },
          end() {
            opts.lookup('www.youtube.com', {}, (err, addr, fam) => {
              assert.ifError(err)
              pinnedRequests.push({ url: String(url), addr, fam, servername: opts.servername })
            })
            const html = `<html><body><script>var ytInitialPlayerResponse = ${JSON.stringify({
              playabilityStatus: { status: 'OK' },
              videoDetails: { videoId: 'jNQXAC9IVRw', title: 'Pinned Zoo' },
            })};</script></body></html>`
            const fakeIncoming = Object.assign(Readable.from([Buffer.from(html)]), {
              statusCode: 200,
              headers: { 'content-type': 'text/html' },
            })
            onRes(fakeIncoming)
          },
          destroy() {},
        }
        return req
      },
    }).get('youtube')
    const pinnedRes = await ytPinned.collectPost({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' })
    assert.equal(pinnedRes.ok, true)
    assert.equal(pinnedRes.data.title, 'Pinned Zoo')
    assert.deepEqual(pinnedRequests, [{
      url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
      addr: '142.250.190.78',
      fam: 4,
      servername: 'www.youtube.com',
    }])
  })

  it('keeps authoritative player.videoDetails over unrelated sidebar recommendations on YouTube /watch pages', async () => {
    const htmlWithSidebarRecommendations = `<html><head><title>Me at the zoo - YouTube</title></head><body><script>var ytInitialPlayerResponse = ${JSON.stringify({
      playabilityStatus: { status: 'OK' },
      videoDetails: {
        videoId: 'jNQXAC9IVRw',
        title: 'Me at the zoo',
        shortDescription: 'The first video on YouTube.',
        author: 'jawed',
        lengthSeconds: '19',
        viewCount: '350000000',
        thumbnail: {
          thumbnails: [
            { url: 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg' },
          ],
        },
      },
      microformat: {
        playerMicroformatRenderer: {
          publishDate: '2005-04-24',
        },
      },
    })};</script><script>var ytInitialData = ${JSON.stringify({
      contents: {
        twoColumnWatchNextResults: {
          secondaryResults: {
            secondaryResults: {
              results: [
                {
                  lockupViewModel: {
                    contentId: 'unrelated999',
                    contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                    metadata: {
                      lockupMetadataViewModel: {
                        title: { content: '15 Times Chat WARNED Streamers' },
                        metadata: {
                          contentMetadataViewModel: {
                            metadataRows: [{ metadataParts: [{ text: { content: '8M views' } }] }],
                          },
                        },
                      },
                    },
                    contentImage: {
                      thumbnailViewModel: {
                        image: { sources: [{ url: 'https://i.ytimg.com/vi/unrelated999/hqdefault.jpg' }] },
                        overlays: [{ thumbnailBottomOverlayViewModel: { badges: [{ thumbnailBadgeViewModel: { text: '17:26' } }] } }],
                      },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    })};</script></body></html>`

    const yt = createDirectTransportRegistry({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => htmlWithSidebarRecommendations,
      }),
    }).get('youtube')

    const res = await yt.collectPost({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' })
    assert.equal(res.ok, true)
    assert.equal(res.data.title, 'Me at the zoo')
    assert.equal(res.data.text, 'The first video on YouTube.')
    assert.equal(res.data.duration, 19)
    assert.equal(res.data.stats.views, 350_000_000)
    assert.equal(res.data.cover_url, 'https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg')
    assert.equal(res.data.author.name, 'jawed')
    assert.equal(res.data.posted_at, '2005-04-24T00:00:00.000Z')

    const mismatchedHtml = `<html><head><title>Real Target Title</title><meta property="og:image" content="https://i.ytimg.com/vi/jNQXAC9IVRw/hqdefault.jpg" /></head><body><script>var ytInitialPlayerResponse = ${JSON.stringify({
      playabilityStatus: { status: 'OK' },
      videoDetails: {
        videoId: 'staleOtherId',
        title: 'Stale Previous Video',
        shortDescription: 'Stale description',
        author: 'Stale Author',
        lengthSeconds: '999',
        viewCount: '777',
      },
      microformat: {
        playerMicroformatRenderer: {
          publishDate: '1999-01-01',
        },
      },
    })};</script></body></html>`
    const ytMismatch = createDirectTransportRegistry({
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw',
        headers: new Headers({ 'content-type': 'text/html' }),
        text: async () => mismatchedHtml,
      }),
    }).get('youtube')
    const mismatchRes = await ytMismatch.collectPost({ url: 'https://www.youtube.com/watch?v=jNQXAC9IVRw' })
    assert.equal(mismatchRes.ok, true)
    assert.equal(mismatchRes.data.title, 'Real Target Title')
    assert.equal(mismatchRes.data.duration, null)
    assert.equal(mismatchRes.data.stats.views, null)
    assert.equal(mismatchRes.data.author.name, '')
    assert.equal(mismatchRes.data.posted_at, null)
  })
})
