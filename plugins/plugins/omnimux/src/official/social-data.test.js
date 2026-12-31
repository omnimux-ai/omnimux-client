import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { createOfficialClient } from './client.js'
import * as socialDataModule from './social-data.js'
import {
  SOCIAL_DATA_CATALOG,
  SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE,
  extractTikTokAwemeId,
  extractTweetId,
  extractTikTokShopProductId,
  extractYouTubeVideoId,
  extractYouTubeChannelId,
  fetchSocialData,
  normalizeShopShareLink,
  pickSocialPayload,
  resolveSocialDataModel,
} from './social-data.js'

describe('social data catalog', () => {
  it('sends the same bare account username for stored handles and direct usernames on the four collection routes', async () => {
    for (const [platform, capability, field] of [
      ['x', 'user', 'screen_name'], ['x', 'posts', 'screen_name'],
      ['tiktok', 'user', 'uniqueId'], ['tiktok', 'posts', 'unique_id'],
    ]) {
      for (const id of ['@sample_name', 'sample_name']) {
        const args = Object.freeze({ platform, capability, id })
        const calls = []
        await fetchSocialData({ async withSk(path, options) {
          calls.push({ path, options })
          return { code: 200, data: { items: [] } }
        } }, args)
        assert.equal(calls.length, 1)
        assert.equal(calls[0].path, '/v1/chat/completions')
        assert.equal(calls[0].options.body[field], 'sample_name')
        assert.equal(calls[0].options.headers?.['X-Omnimux-Group'], undefined)
        assert.equal(args.id, id)
      }
    }
    assert.equal(resolveSocialDataModel({ platform: 'youtube', capability: 'user', id: '@sample_name' }).value, '@sample_name')
    assert.equal(resolveSocialDataModel({ platform: 'x', capability: 'search', query: '@sample_name' }).value, '@sample_name')
  })

  it('routes every cloud social data capability with the dedicated social-data-tikhub group per request without sticky leakage', async () => {
    const requests = []
    const client = createOfficialClient({
      siteBaseUrl: 'https://site.example', apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key', resolveAccess: async () => ({ token: '' }),
      fetcher: async (url, init) => {
        requests.push({ url, init })
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { items: [] } }) }
      },
    })
    const signal = new AbortController().signal
    const pairs = Object.entries(SOCIAL_DATA_CATALOG).flatMap(([platform, capabilities]) =>
      Object.entries(capabilities).map(([capability, model]) => ({ platform, capability, model })))
    assert.equal('SOCIAL_DATA_GROUP' in socialDataModule, false)
    assert.equal(pairs.length, 38)
    for (const { platform, capability, model } of pairs) {
      await fetchSocialData(client, { platform, capability, id: '12345678' }, { signal, allowPublicTweet: false })
      const { url, init } = requests.at(-1)
      assert.equal(url, 'https://api.example/v1/chat/completions')
      assert.equal(JSON.parse(init.body).model, model)
      assert.equal(init.headers.authorization, 'Bearer fixture-key')
      assert.equal(init.signal, signal)
      assert.equal(init.headers['X-Omnimux-Group'], undefined, model)
    }
    // Verify explicit per-request group option does not leak to subsequent client calls.
    await fetchSocialData(client, { platform: 'tiktok', capability: 'user', id: '12345678' }, { signal, group: 'custom-group' })
    assert.equal(requests.at(-1).init.headers['X-Omnimux-Group'], 'custom-group')
    await client.withSk('/v1/models')
    assert.equal(requests.at(-1).url, 'https://api.example/v1/models')
    assert.equal(requests.at(-1).init.headers['X-Omnimux-Group'], undefined)
    assert.equal(requests.length, pairs.length + 2)
  })

  it('uses default routing without X-Omnimux-Group for TikTok Shop search, product detail, reviews, and creator videos', async () => {
    const requests = []
    const client = createOfficialClient({
      siteBaseUrl: 'https://site.example', apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key', resolveAccess: async () => ({ token: '' }),
      fetcher: async (url, init) => {
        requests.push({ url, headers: init.headers, body: JSON.parse(init.body) })
        return { ok: true, status: 200, json: async () => ({ code: 200, data: { products: [] } }) }
      },
    })
    await fetchSocialData(client, { platform: 'tiktok', capability: 'shop_search_v2', query: 'serum', region: 'US' })
    await fetchSocialData(client, { platform: 'tiktok', capability: 'shop_product', id: '1732604036473983816', region: 'US' })
    await fetchSocialData(client, { platform: 'tiktok', capability: 'shop_reviews_v2', id: '1732604036473983816', region: 'US' })
    await fetchSocialData(client, { platform: 'tiktok', capability: 'creator_search_videos', query: 'serum', region: 'US' })
    assert.equal(requests.length, 4)
    for (const req of requests) {
      assert.equal(req.headers['X-Omnimux-Group'], undefined)
    }
    assert.equal(requests[0].body.model, 'tiktok-shop-search-v2')
    assert.equal(requests[0].body.search_word, 'serum')
    assert.equal(requests[0].body.region, 'US')
    assert.equal(requests[1].body.model, 'tiktok-shop-product-v3')
    assert.equal(requests[1].body.product_id, '1732604036473983816')
    assert.equal(requests[2].body.model, 'tiktok-shop-reviews-v2')
    assert.equal(requests[2].body.product_id, '1732604036473983816')
    assert.equal(requests[3].body.model, 'tiktok-creator-search-videos')
    assert.equal(requests[3].body.keyword, 'serum')
  })

  it('keeps account collection cancellation before and during a grouped request', async () => {
    const aborted = new AbortController()
    const reason = new Error('fixture cancellation')
    aborted.abort(reason)
    let requests = 0
    const client = createOfficialClient({
      siteBaseUrl: 'https://site.example', resolveApiKey: () => 'fixture-key', resolveAccess: async () => ({ token: '' }),
      fetcher: async (_url, init) => {
        requests += 1
        assert.equal(init.headers['X-Omnimux-Group'], undefined)
        return new Promise((_resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }))
      },
    })
    await assert.rejects(fetchSocialData(client, { platform: 'x', capability: 'user', id: 'sample' }, { signal: aborted.signal }), (error) => error === reason)
    assert.equal(requests, 0)
    const active = new AbortController()
    const pending = fetchSocialData(client, { platform: 'tiktok', capability: 'posts', id: 'sample' }, { signal: active.signal })
    await new Promise((resolve) => setImmediate(resolve))
    active.abort(reason)
    await assert.rejects(pending, (error) => error === reason)
    assert.equal(requests, 1)
  })

  it('keeps authentication, quota, channel and business failures on grouped collection requests', async () => {
    for (const [status, body, expected] of [
      [401, { error: 'unauthorized' }, 'needs-omnimux'],
      [402, { error: 'payment required' }, 'quota-exceeded'],
      [503, { error: { message: '分组 default 下模型 x-user 无可用渠道（distributor）' } }, 'CHANNEL_UNAVAILABLE'],
      [200, { success: false, data: { nickname: 'Sample' } }, 'omnimux-request-failed'],
    ]) {
      const client = createOfficialClient({
        siteBaseUrl: 'https://site.example', resolveApiKey: () => 'fixture-key', resolveAccess: async () => ({ token: '' }),
        fetcher: async (_url, init) => {
          assert.equal(init.headers['X-Omnimux-Group'], undefined)
          return { ok: status < 400, status, json: async () => body }
        },
      })
      await assert.rejects(fetchSocialData(client, { platform: 'x', capability: 'user', id: 'sample' }),
        (error) => error instanceof OmnimuxError && error.code === expected)
    }
  })

  it('uses SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE on 503 withSk errors while preserving non-channel errors', async () => {
    assert.equal(SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE, '社媒数据通道暂不可用，请稍后重试')

    const client503 = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key',
      resolveAccess: async () => ({ token: '' }),
      fetcher: async () => ({
        ok: false,
        status: 503,
        json: async () => ({
          error: { message: '分组 social-data-tikhub 下模型 tiktok-shop-search-v2 无可用渠道（distributor）' },
        }),
      }),
    })
    await assert.rejects(
      fetchSocialData(client503, { platform: 'tiktok', capability: 'shop_search_v2', query: 'serum', region: 'US' }),
      (error) => error instanceof OmnimuxError
        && error.code === 'CHANNEL_UNAVAILABLE'
        && error.message === SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE
        && !error.message.includes('该模型当前不可用')
        && error.status === 503
        && error.retryable === true,
    )

    const authClient = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key',
      resolveAccess: async () => ({ token: '' }),
      fetcher: async () => ({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) }),
    })
    await assert.rejects(
      fetchSocialData(authClient, { platform: 'tiktok', capability: 'shop_search_v2', query: 'serum', region: 'US' }),
      (error) => error instanceof OmnimuxError
        && error.code === 'needs-omnimux'
        && error.message !== SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE,
    )

    const quotaClient = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => 'fixture-key',
      resolveAccess: async () => ({ token: '' }),
      fetcher: async () => ({ ok: false, status: 402, json: async () => ({ error: 'payment required' }) }),
    })
    await assert.rejects(
      fetchSocialData(quotaClient, { platform: 'tiktok', capability: 'shop_search_v2', query: 'serum', region: 'US' }),
      (error) => error instanceof OmnimuxError
        && error.code === 'quota-exceeded'
        && error.message !== SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE,
    )

    const abortReason = new DOMException('aborted by caller', 'AbortError')
    await assert.rejects(
      fetchSocialData({
        withSk: async () => {
          throw abortReason
        },
      }, { platform: 'tiktok', capability: 'shop_search_v2', query: 'serum', region: 'US' }),
      (error) => error === abortReason,
    )
  })

  it('uses SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE for channel-unavailable envelopes in pickSocialPayload and fetchSocialData', async () => {
    assert.throws(
      () => pickSocialPayload({
        code: 503,
        error: { message: '分组 social-data-tikhub 下模型 tiktok-shop-product-v3 无可用渠道（distributor）' },
      }),
      (error) => error instanceof OmnimuxError
        && error.code === 'CHANNEL_UNAVAILABLE'
        && error.message === SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE
        && !error.message.includes('该模型当前不可用')
        && error.status === 503
        && error.retryable === true,
    )

    assert.throws(
      () => pickSocialPayload({
        success: false,
        error: { code: 'CHANNEL_UNAVAILABLE', message: 'get_channel_failed' },
      }),
      (error) => error instanceof OmnimuxError
        && error.code === 'CHANNEL_UNAVAILABLE'
        && error.message === SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE
        && !error.message.includes('该模型当前不可用')
        && error.status === 503
        && error.retryable === true,
    )

    await assert.rejects(
      fetchSocialData({
        withSk: async () => ({
          success: false,
          error: { message: '分组 social-data-tikhub 下模型 tiktok-shop-reviews-v2 无可用渠道（distributor）' },
        }),
      }, { platform: 'tiktok', capability: 'shop_reviews_v2', id: '1732604036473983816', region: 'US' }),
      (error) => error instanceof OmnimuxError
        && error.code === 'CHANNEL_UNAVAILABLE'
        && error.message === SOCIAL_DATA_CHANNEL_UNAVAILABLE_MESSAGE
        && !error.message.includes('该模型当前不可用')
        && error.status === 503
        && error.retryable === true,
    )
  })

  it('resolves documented platform pairs and business fields', () => {
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'video', url: 'https://tiktok.com/@a/video/7123' }).model, 'tiktok-video')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'video', url: 'https://tiktok.com/@a/video/7123' }).field, 'aweme_id')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'video', url: 'https://tiktok.com/@a/video/7123' }).value, '7123')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'video', url: 'https://www.tiktok.com/@kateestills/photo/7555186216296008990?is_from_webapp=1' }).value, '7555186216296008990')
    assert.equal(extractTikTokAwemeId('https://www.tiktok.com/@kateestills/photo/7555186216296008990'), '7555186216296008990')
    assert.equal(extractTikTokAwemeId('https://www.tiktok.com/photo/7555186216296008990'), '7555186216296008990')
    assert.equal(extractTikTokAwemeId('https://m.tiktok.com/v/7555186216296008990.html'), '7555186216296008990')
    assert.equal(extractTikTokAwemeId('https://www.tiktok.com/player/v1/7555186216296008990?autoplay=1'), '7555186216296008990')
    assert.equal(extractTikTokAwemeId('https://www.tiktok.com/@kateestills?share_item_id=7555186216296008990'), '7555186216296008990')
    assert.equal(extractTikTokAwemeId('https://www.tiktok.com/@kateestills'), '')
    assert.equal(extractTikTokAwemeId('https://www.tiktok.com/about'), '')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'user', id: 'ada' }).model, 'tiktok-user')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'user', id: 'ada' }).field, 'uniqueId')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'posts', id: 'ada' }).field, 'unique_id')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'search', query: 'trend' }).field, 'keyword')

    assert.equal(resolveSocialDataModel({ platform: 'instagram', capability: 'post', url: 'https://i' }).field, 'url')
    assert.equal(resolveSocialDataModel({ platform: 'instagram', capability: 'user', id: 'ada' }).field, 'username')
    assert.equal(resolveSocialDataModel({ platform: 'instagram', capability: 'posts', id: 'ada' }).field, 'username')
    assert.equal(resolveSocialDataModel({ platform: 'instagram', capability: 'search', query: 'art' }).field, 'query')

    assert.equal(resolveSocialDataModel({ platform: 'youtube', capability: 'video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }).field, 'video_id')
    assert.equal(resolveSocialDataModel({ platform: 'youtube', capability: 'video', url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ' }).value, 'dQw4w9WgXcQ')
    assert.equal(resolveSocialDataModel({ platform: 'youtube', capability: 'user', id: 'ada' }).field, 'channel_id')
    assert.equal(resolveSocialDataModel({ platform: 'youtube', capability: 'posts', id: 'ada' }).field, 'channel_id')
    assert.equal(resolveSocialDataModel({ platform: 'youtube', capability: 'search', query: 'news' }).field, 'search_query')

    assert.equal(resolveSocialDataModel({ platform: 'x', capability: 'tweet', url: 'https://x.com/u/status/2094156823020323038?s=20' }).model, 'x-tweet')
    assert.equal(resolveSocialDataModel({ platform: 'x', capability: 'tweet', url: 'https://x.com/u/status/2094156823020323038?s=20' }).field, 'tweet_id')
    assert.equal(resolveSocialDataModel({ platform: 'x', capability: 'tweet', url: 'https://x.com/u/status/2094156823020323038?s=20' }).value, '2094156823020323038')
    assert.equal(resolveSocialDataModel({ platform: 'x', capability: 'user', id: 'ada' }).field, 'screen_name')
    assert.equal(resolveSocialDataModel({ platform: 'x', capability: 'posts', id: 'ada' }).field, 'screen_name')
    assert.equal(resolveSocialDataModel({ platform: 'x', capability: 'search', query: 'ai' }).field, 'keyword')
  })

  it('extracts tweet ids from status urls', () => {
    assert.equal(extractTweetId('2094156823020323038'), '2094156823020323038')
    assert.equal(
      extractTweetId('https://x.com/topbustymodels/status/2094156823020323038?s=20'),
      '2094156823020323038',
    )
    assert.equal(extractTweetId('https://twitter.com/u/status/1'), '1')
    assert.equal(extractTweetId('https://x.com/home'), '')
  })

  it('extracts youtube video and channel ids from various URL formats', () => {
    assert.equal(extractYouTubeVideoId('dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(extractYouTubeVideoId('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')

    assert.equal(extractYouTubeChannelId('UCBJycsmduvYEL83R_U4JriQ'), 'UCBJycsmduvYEL83R_U4JriQ')
    assert.equal(extractYouTubeChannelId('@mkbhd'), '@mkbhd')
    assert.equal(extractYouTubeChannelId('https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ'), 'UCBJycsmduvYEL83R_U4JriQ')
    assert.equal(extractYouTubeChannelId('https://www.youtube.com/@mkbhd'), '@mkbhd')
    assert.equal(extractYouTubeChannelId('https://www.youtube.com/c/mkbhd'), '@mkbhd')

    const userModel = resolveSocialDataModel({ platform: 'youtube', capability: 'user', url: 'https://www.youtube.com/@mkbhd' })
    assert.equal(userModel.model, 'youtube-user')
    assert.equal(userModel.field, 'channel_id')
    assert.equal(userModel.value, '@mkbhd')

    const postsModel = resolveSocialDataModel({ platform: 'youtube', capability: 'posts', url: 'https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ' })
    assert.equal(postsModel.model, 'youtube-posts')
    assert.equal(postsModel.field, 'channel_id')
    assert.equal(postsModel.value, 'UCBJycsmduvYEL83R_U4JriQ')
  })

  it('rejects an unknown pair before HTTP', () => {
    assert.throws(
      () => resolveSocialDataModel({ platform: 'tiktok', capability: 'invalid_cap', url: 'https://t' }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => resolveSocialDataModel({ platform: 'unknown_platform', capability: 'video', url: 'https://t' }),
      (error) => error instanceof OmnimuxError && error.code === 'omnimux-invalid-request',
    )
  })

  it('posts top-level business fields and prefers envelope data', async () => {
    const seen = []
    const result = await fetchSocialData({
      async withSk(path, opts) {
        seen.push({ path, opts })
        return {
          code: 200,
          data: {
            text: 'hello',
            media: {
              video: [{
                media_url_https: 'https://pbs.twimg.com/thumb.jpg',
                variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/a.mp4' }],
              }],
            },
          },
        }
      },
    }, { platform: 'x', capability: 'tweet', url: 'https://x.com/u/status/2094156823020323038' }, { allowPublicTweet: false })

    assert.equal(seen[0].path, '/v1/chat/completions')
    assert.equal(seen[0].opts.body.model, 'x-tweet')
    assert.equal(seen[0].opts.body.messages[0].content, '.')
    assert.equal(seen[0].opts.body.tweet_id, '2094156823020323038')
    assert.equal(result.field, 'tweet_id')
    assert.equal(result.value, '2094156823020323038')
    assert.equal(result.data.text, 'hello')
    assert.equal(result.data.media.video[0].variants[0].url, 'https://video.twimg.com/a.mp4')
  })

  it('still parses chat-completions content when envelope data is absent', async () => {
    const result = await fetchSocialData({
      async withSk() {
        return {
          choices: [{ message: { content: '{"title":"clip"}' } }],
        }
      },
    }, { platform: 'tiktok', capability: 'video', id: '7123456789012345678' })
    assert.equal(result.data.title, 'clip')
    assert.equal(result.field, 'aweme_id')
    assert.equal(result.value, '7123456789012345678')
  })

  it('pickSocialPayload prefers envelope data over choices', () => {
    const payload = pickSocialPayload({
      code: 200,
      data: { id: '1', text: 't' },
      choices: [{ message: { content: '{"title":"ignored"}' } }],
    })
    assert.equal(payload.id, '1')
    assert.equal(payload.text, 't')
  })

  it('rejects explicit business failures before unwrapping otherwise usable data', async () => {
    for (const failure of [{ code: 500 }, { success: false }, { ok: false }, { code: -1 }, { status_code: 500 }, { status: 'failed' }, { status: 'denied' }, { error: { message: 'upstream failed' } }]) {
      for (const capability of ['user', 'posts']) await assert.rejects(
        fetchSocialData({ withSk: async () => ({ ...failure, data: { nickname: 'Sample', items: [] } }) },
          { platform: 'tiktok', capability, id: 'sample' }),
        (error) => error instanceof OmnimuxError && error.code === 'omnimux-request-failed',
      )
    }
  })

  it('keeps successful zero and HTTP-style business codes and empty lists', () => {
    for (const code of [0, '0', 200, '200']) {
      assert.deepEqual(pickSocialPayload({ code, data: { items: [] } }), { items: [] })
    }
  })

  it('preserves authentication and quota reasons without echoing an arbitrary upstream message', () => {
    for (const [marker, expected] of [[{ code: 401 }, 'needs-omnimux'], [{ status: 401 }, 'needs-omnimux'], [{ status_code: 402 }, 'quota-exceeded'], [{ code: 500 }, 'omnimux-request-failed']]) {
      assert.throws(() => pickSocialPayload({ ...marker, message: 'secret-value-must-not-be-shown', data: {} }),
        (error) => error.code === expected && !error.message.includes('secret-value-must-not-be-shown'))
    }
  })
})


  it('resolves TikTok Shop product models and region extras', () => {
    const v3 = resolveSocialDataModel({
      platform: 'tiktok',
      capability: 'shop_product',
      url: 'https://shop.tiktok.com/sg/pdp/1733226176534972037',
    })
    assert.equal(v3.model, 'tiktok-shop-product-v3')
    assert.equal(v3.field, 'product_id')
    assert.equal(v3.value, '1733226176534972037')
    assert.equal(v3.extras.region, 'SG')

    const link = resolveSocialDataModel({
      platform: 'tiktok',
      capability: 'shop_product_link',
      url: 'https://shop.tiktok.com/sg/pdp/1733226176534972037',
    })
    assert.equal(link.model, 'tiktok-shop-product-link')
    assert.equal(link.field, 'share_link')
    assert.match(link.value, /view\/product\/1733226176534972037/)
    assert.equal(extractTikTokShopProductId('https://shop.tiktok.com/view/product/1733226176534972037'), '1733226176534972037')
    assert.equal(extractTikTokShopProductId('https://shop.tiktok.com/sg/pdp/mini-perfume-bottle/1733226176534972037'), '1733226176534972037')
    assert.equal(
      normalizeShopShareLink('https://shop.tiktok.com/sg/pdp/mini-perfume-bottle/1733226176534972037'),
      'https://shop.tiktok.com/view/product/1733226176534972037?region=sg&locale=en',
    )
    assert.match(
      normalizeShopShareLink('https://shop.tiktok.com/sg/pdp/1733226176534972037'),
      /view\/product\/1733226176534972037/,
    )
  })

  it('posts product_id and region for shop_product', async () => {
    const seen = []
    await fetchSocialData({
      async withSk(path, opts) {
        seen.push({ path, opts })
        return { code: 200, data: { ok: true } }
      },
    }, {
      platform: 'tiktok',
      capability: 'shop_product',
      url: 'https://shop.tiktok.com/sg/pdp/1733226176534972037',
    })
    assert.equal(seen[0].opts.body.model, 'tiktok-shop-product-v3')
    assert.equal(seen[0].opts.body.product_id, '1733226176534972037')
    assert.equal(seen[0].opts.body.region, 'SG')
  })

  it('resolves all 16 advanced TikTok Shop and creator models', () => {
    // Shop & link
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_shop_link', url: 'https://shop.tiktok.com/s/foo' }).model, 'tiktok-shop-shop-link')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_reviews_v2', id: '123' }).model, 'tiktok-shop-reviews-v2')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_categories', region: 'US' }).model, 'tiktok-shop-categories')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_categories', region: 'US' }).field, 'region')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_category_products', id: 'cat_1', region: 'US' }).model, 'tiktok-shop-category-products')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_category_products', id: 'cat_1', region: 'US' }).extras.region, 'US')
    
    // Live
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'live_room_id', url: 'https://www.tiktok.com/@live/live' }).model, 'tiktok-live-room-id')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_live_products', id: 'room_123', author_id: 'auth_456' }).model, 'tiktok-shop-live-products')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_live_products', id: 'room_123', author_id: 'auth_456' }).extras.author_id, 'auth_456')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_live_products_v2', id: 'room_123' }).model, 'tiktok-shop-live-products-v2')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_live_products_v2', id: 'room_123' }).extras.author_id, '0')

    // Search & Sellers
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_creator', id: 'uid_123' }).model, 'tiktok-shop-creator')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_search_v2', query: 'dress', region: 'GB' }).model, 'tiktok-shop-search-v2')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_search_suggest', query: 'bag' }).model, 'tiktok-shop-search-suggest')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'shop_seller_products_v2', id: 'seller_123' }).model, 'tiktok-shop-seller-products-v2')

    // Creator insights
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'creator_milestones', id: 'user_123' }).model, 'tiktok-creator-milestones')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'creator_search_insights', query: 'tech' }).model, 'tiktok-creator-search-insights')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'creator_search_detail', id: 'qid_123' }).model, 'tiktok-creator-search-detail')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'creator_search_trend', id: 'qid_123' }).model, 'tiktok-creator-search-trend')
    assert.equal(resolveSocialDataModel({ platform: 'tiktok', capability: 'creator_search_videos', query: 'fitness' }).model, 'tiktok-creator-search-videos')
  })

describe('research video routing and fallback in fetchSocialData', () => {
  it('routes all 5 primary research platforms and dialect aliases to POST /api/research/v1/video', async () => {
    const cases = [
      ['wechat-channels', 'https://weixin.qq.com/sph/AB6yttD4dj', 'wechat-channels'],
      ['wechat_channels', 'https://weixin.qq.com/sph/AB6yttD4dj', 'wechat-channels'],
      ['douyin', 'https://v.douyin.com/iJabc123/', 'douyin'],
      ['xiaohongshu', 'https://xhslink.cn/o/abc123', 'xiaohongshu'],
      ['xhs', 'https://www.xiaohongshu.com/user/profile/u1/64a1b2c3d4e5f6a7b8c9d0e1', 'xiaohongshu'],
      ['kuaishou', 'https://www.kuaishou.com/short-video/3xabcde987654', 'kuaishou'],
      ['bilibili', 'https://www.bilibili.com/video/BV1xx411c7mD?p=2', 'bilibili'],
    ]

    for (const [platform, url, expectedPlatform] of cases) {
      const patCalls = []
      const skCalls = []
      const client = {
        siteBaseUrl: 'https://omnimux.ai',
        async withSk(path, opts) {
          skCalls.push({ path, opts })
          throw new Error('must not call withSk')
        },
        async withPat(path, opts) {
          patCalls.push({ path, opts })
          return {
            success: true,
            data: {
              platform: expectedPlatform,
              id: 'id_1',
              url,
              title: `样本 ${expectedPlatform}`,
              download_url: `/api/research/v1/media?p=${expectedPlatform}&t=video&s=sig`,
              cover_url: `/api/research/v1/media?p=${expectedPlatform}&t=image&s=cov`,
            },
          }
        },
      }
      const res = await fetchSocialData(client, { platform, capability: 'video', url })
      assert.equal(skCalls.length, 0)
      assert.equal(patCalls.length, 1)
      assert.equal(patCalls[0].path, '/api/research/v1/video')
      assert.equal(patCalls[0].opts.body.url, url)
      assert.equal(res.source, 'research-video')
      assert.equal(res.platform, expectedPlatform)
      assert.equal(res.data.download_url, `https://omnimux.ai/api/research/v1/media?p=${expectedPlatform}&t=video&s=sig`)
    }

    // Account/search capabilities for research platforms stay unsupported cleanly
    await assert.rejects(
      () => fetchSocialData({ withSk: async () => ({}), withPat: async () => ({}) }, { platform: 'douyin', capability: 'user', id: 'u1' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
  })

  it('routes TikTok short links and instagr.am links to research-video first when PAT is signed in', async () => {
    for (const [platform, capability, url] of [
      ['tiktok', 'video', 'https://vt.tiktok.com/ZS2abc123/'],
      ['tiktok', 'video', 'https://vm.tiktok.com/ZM8abc123/'],
      ['tiktok', 'video', 'https://www.tiktok.com/t/ZT8abc123/'],
      ['instagram', 'post', 'https://instagr.am/reel/C1234567890/'],
    ]) {
      const seenPat = []
      const res = await fetchSocialData({
        siteBaseUrl: 'https://omnimux.ai',
        async withSk() {
          throw new Error('must not call withSk when withPat succeeds')
        },
        async withPat(path, opts) {
          seenPat.push({ path, opts })
          return {
            success: true,
            data: {
              platform,
              url,
              title: '短链解析成功',
              download_url: '/api/research/v1/media?p=tiktok&t=video&s=ok',
            },
          }
        },
      }, { platform, capability, url })
      assert.equal(seenPat.length, 1)
      assert.equal(res.source, 'research-video')
      assert.equal(res.data.title, '短链解析成功')
    }
  })

  it('falls back to research-video on recoverable withSk errors while preserving original error when PAT also fails', async () => {
    const recovered = await fetchSocialData({
      siteBaseUrl: 'https://omnimux.ai',
      async withSk() {
        throw new OmnimuxError('omnimux-unconfigured', 'set OMNIMUX_API_KEY')
      },
      async withPat() {
        return {
          success: true,
          data: {
            platform: 'instagram',
            url: 'https://www.instagram.com/reel/C1234567890/',
            title: 'IG 兜底成功',
            download_url: '/api/research/v1/media?p=instagram&t=video&s=ig',
          },
        }
      },
    }, { platform: 'instagram', capability: 'post', url: 'https://www.instagram.com/reel/C1234567890/' })
    assert.equal(recovered.source, 'research-video')
    assert.equal(recovered.data.title, 'IG 兜底成功')

    // TikTok photo posts must NOT fall back to research video endpoint
    let patCalledForPhoto = false
    await assert.rejects(
      () => fetchSocialData({
        siteBaseUrl: 'https://omnimux.ai',
        async withSk() {
          throw new OmnimuxError('CHANNEL_UNAVAILABLE', 'unavailable', { status: 503, retryable: true })
        },
        async withPat() {
          patCalledForPhoto = true
          return { success: true, data: {} }
        },
      }, { platform: 'tiktok', capability: 'video', url: 'https://www.tiktok.com/@u/photo/7555186216296008990' }),
      (err) => err instanceof OmnimuxError && err.code === 'CHANNEL_UNAVAILABLE',
    )
    assert.equal(patCalledForPhoto, false)

    // When PAT is unauthenticated, preserve the original withSk error code/message
    await assert.rejects(
      () => fetchSocialData({
        siteBaseUrl: 'https://omnimux.ai',
        async withSk() {
          throw new OmnimuxError('omnimux-unconfigured', 'set OMNIMUX_API_KEY')
        },
        async withPat() {
          throw new OmnimuxError('needs-omnimux', 'sign in')
        },
      }, { platform: 'tiktok', capability: 'video', url: 'https://www.tiktok.com/@u/video/7555186216296008990' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-unconfigured',
    )

    // Non-recoverable withSk errors must NOT trigger research fallback
    for (const nonRetryCode of ['quota-exceeded', 'client-version-too-old', 'needs-omnimux']) {
      let patCalled = false
      await assert.rejects(
        () => fetchSocialData({
          siteBaseUrl: 'https://omnimux.ai',
          async withSk() {
            throw new OmnimuxError(nonRetryCode, `error:${nonRetryCode}`)
          },
          async withPat() {
            patCalled = true
            return { success: true, data: {} }
          },
        }, { platform: 'tiktok', capability: 'video', url: 'https://www.tiktok.com/@u/video/7555186216296008990' }),
        (err) => err instanceof OmnimuxError && err.code === nonRetryCode,
      )
      assert.equal(patCalled, false, `${nonRetryCode} must not fall back to withPat`)
    }
  })

  it('extracts handles from profile URLs, forwards posts pagination extras, and refuses query fallback for posts', () => {
    const ttPosts = resolveSocialDataModel({
      platform: 'tiktok',
      capability: 'posts',
      url: 'https://www.tiktok.com/@creator_one?lang=en',
      cursor: '1700000000',
    })
    assert.equal(ttPosts.value, 'creator_one')
    assert.equal(ttPosts.extras.cursor, '1700000000')

    const xPosts = resolveSocialDataModel({
      platform: 'x',
      capability: 'posts',
      url: 'https://x.com/handle_two',
      cursor: 'cur_abc',
    })
    assert.equal(xPosts.value, 'handle_two')
    assert.equal(xPosts.extras.cursor, 'cur_abc')

    const ytPosts = resolveSocialDataModel({
      platform: 'youtube',
      capability: 'posts',
      url: 'https://www.youtube.com/@mkbhd',
      continuation_token: 'tok_xyz',
    })
    assert.equal(ytPosts.value, '@mkbhd')
    assert.equal(ytPosts.extras.continuation_token, 'tok_xyz')

    assert.throws(
      () => resolveSocialDataModel({ platform: 'x', capability: 'posts', url: 'https://x.com/home' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => resolveSocialDataModel({ platform: 'tiktok', capability: 'posts', query: 'only_cursor' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    assert.throws(
      () => resolveSocialDataModel({ platform: 'x', capability: 'posts', url: 'https://x.com/notifications' }),
      (err) => err instanceof OmnimuxError && err.code === 'omnimux-invalid-request',
    )
    const noQueryCursor = resolveSocialDataModel({
      platform: 'tiktok',
      capability: 'posts',
      id: 'creator_one',
      query: 'unrelated',
    })
    assert.equal(noQueryCursor.extras.cursor, undefined)
  })

  it('propagates dedicated research-video channel-unavailable message for primary research platforms', async () => {
    const client = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => '',
      resolveAccess: async () => ({ token: 'pat-tok', userId: 42 }),
      fetcher: async () => Response.json({
        error: { message: '当前分组 auto 下模型 research-video 无可用渠道 (distributor)' },
      }, { status: 503 }),
    })

    await assert.rejects(
      () => fetchSocialData(client, {
        platform: 'xiaohongshu',
        capability: 'video',
        url: 'https://www.xiaohongshu.com/explore/sample123',
      }),
      (err) => {
        assert.ok(err instanceof OmnimuxError)
        assert.equal(err.code, 'CHANNEL_UNAVAILABLE')
        assert.equal(err.status, 503)
        assert.equal(err.retryable, true)
        assert.equal(err.message, '社媒视频解析通道暂不可用，请稍后重试')
        assert.equal(err.message.includes('该模型当前不可用'), false)
        return true
      },
    )
  })

  it('normalizes HTTP 405 route-method failures across search capabilities as non-retryable with remediation in message', async () => {
    const cases = [
      { platform: 'x', capability: 'search', model: 'x-search', field: 'keyword', query: '(from:sample_author) (device OR hardware) -filter:replies' },
      { platform: 'x', capability: 'search', model: 'x-search', field: 'keyword', query: '("sample phrase" OR keyword) min_faves:5' },
      { platform: 'tiktok', capability: 'search', model: 'tiktok-search', field: 'keyword', query: 'sample keyword' },
      { platform: 'instagram', capability: 'search', model: 'instagram-search', field: 'query', query: 'sample keyword' },
      { platform: 'youtube', capability: 'search', model: 'youtube-search', field: 'search_query', query: 'sample keyword' },
    ]
    for (const item of cases) {
      const seen = []
      const client = createOfficialClient({
        siteBaseUrl: 'https://site.example',
        apiBaseUrl: 'https://api.example',
        resolveApiKey: () => 'fixture-key',
        resolveAccess: async () => ({ token: '' }),
        fetcher: async (url, init) => {
          seen.push({ url, method: init.method, body: JSON.parse(init.body) })
          return {
            ok: false,
            status: 405,
            json: async () => ({ error: { message: 'Method Not Allowed' } }),
          }
        },
      })
      await assert.rejects(
        () => fetchSocialData(client, { platform: item.platform, capability: item.capability, query: item.query }),
        (error) => error instanceof OmnimuxError
          && error.code === 'omnimux-request-failed'
          && error.status === 405
          && error.retryable === false
          && error.message.includes('HTTP 405')
          && error.message.includes(item.model)
          && /do not retry/i.test(error.message)
          && typeof error.remediation === 'string'
          && error.remediation.includes(`${item.platform}/${item.capability}`)
          && error.remediation.includes(item.model),
      )
      assert.equal(seen.length, 1)
      assert.equal(seen.at(0).url, 'https://api.example/v1/chat/completions')
      assert.equal(seen.at(0).method, 'POST')
      assert.equal(seen.at(0).body.model, item.model)
      assert.equal(seen.at(0).body.messages.length, 1)
    }

    // Preserves HTTP 405 message even when a caller stub throws a raw OmnimuxError without HTTP 405 in text
    await assert.rejects(
      () => fetchSocialData({
        withSk: async () => {
          throw new OmnimuxError('omnimux-request-failed', 'Method Not Allowed', { status: 405 })
        },
      }, { platform: 'x', capability: 'search', query: 'sample query' }),
      (error) => error instanceof OmnimuxError
        && error.status === 405
        && error.retryable === false
        && error.message.includes('Method Not Allowed')
        && error.message.includes('HTTP 405')
        && error.message.includes('x-search'),
    )

    // Substring digits containing "405" must still append "(HTTP 405)"
    await assert.rejects(
      () => fetchSocialData({
        withSk: async () => {
          throw new OmnimuxError('omnimux-request-failed', 'request id 14059 Method Not Allowed', { status: 405 })
        },
      }, { platform: 'x', capability: 'search', query: 'sample query' }),
      (error) => error instanceof OmnimuxError
        && error.status === 405
        && error.retryable === false
        && error.message.includes('14059')
        && error.message.includes('(HTTP 405)'),
    )

    // HTTP 405 must NOT trigger silent withPat research-video fallback on video/post/tweet capabilities
    for (const sibling of [
      { platform: 'tiktok', capability: 'video', url: 'https://www.tiktok.com/@sample/video/7555186216296008990' },
      { platform: 'instagram', capability: 'post', url: 'https://www.instagram.com/reel/C1234567890/' },
      { platform: 'x', capability: 'tweet', url: 'https://x.com/sample/status/1234567890123456789' },
    ]) {
      let patCalled = false
      await assert.rejects(
        () => fetchSocialData({
          siteBaseUrl: 'https://site.example',
          withSk: async () => {
            throw new OmnimuxError('omnimux-request-failed', 'Method Not Allowed (HTTP 405)', { status: 405, retryable: false })
          },
          withPat: async () => {
            patCalled = true
            return { success: true, data: {} }
          },
        }, sibling, { allowPublicTweet: false }),
        (error) => error instanceof OmnimuxError && error.status === 405 && error.retryable === false,
      )
      assert.equal(patCalled, false, `${sibling.platform}/${sibling.capability} HTTP 405 must not fall back to withPat`)
    }

    // HTTP 200 envelope with code 405 must never tell callers to retry ("请稍后重试")
    assert.throws(
      () => pickSocialPayload({ code: 405, error: { message: 'Method Not Allowed' } }),
      (error) => error instanceof OmnimuxError
        && error.status === 405
        && error.retryable === false
        && error.message.includes('HTTP 405')
        && !error.message.includes('请稍后重试'),
    )
    await assert.rejects(
      () => fetchSocialData({
        withSk: async () => ({ code: 405, error: { message: 'Method Not Allowed' } }),
      }, { platform: 'x', capability: 'search', query: 'sample query' }),
      (error) => error instanceof OmnimuxError
        && error.status === 405
        && error.retryable === false
        && error.message.includes('HTTP 405')
        && error.message.includes('x-search')
        && !error.message.includes('请稍后重试'),
    )
  })
})
