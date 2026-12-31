import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isLosslessJson } from '../../lib/host-kit.js'
import { createOfficialClient } from './client.js'
import {
  RESEARCH_PRIMARY_PLATFORMS,
  RESEARCH_VIDEO_PLATFORMS,
  fetchResearchVideo,
  normalizeResearchVideoPayload,
  resolveResearchMediaUrl,
} from './research-video.js'
import { OmnimuxError } from '../errors/omnimux-error.js'

describe('official research-video adapter', () => {
  it('exposes the 8 upstream research platforms and resolves same-origin signed media URLs only', () => {
    for (const p of ['wechat-channels', 'douyin', 'xiaohongshu', 'kuaishou', 'bilibili', 'tiktok', 'instagram', 'x']) {
      assert.equal(RESEARCH_VIDEO_PLATFORMS.has(p), true, `expected ${p} in RESEARCH_VIDEO_PLATFORMS`)
    }
    assert.equal(RESEARCH_VIDEO_PLATFORMS.has('youtube'), false)
    assert.equal(RESEARCH_PRIMARY_PLATFORMS.has('wechat-channels'), true)
    assert.equal(RESEARCH_PRIMARY_PLATFORMS.has('tiktok'), false)

    assert.equal(
      resolveResearchMediaUrl('/api/research/v1/media?p=wechat_channels&t=video&s=sig', 'https://omnimux.ai'),
      'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=video&s=sig',
    )
    assert.equal(
      resolveResearchMediaUrl('https://omnimux.ai/api/research/v1/media?p=bilibili&t=image&s=sig', 'https://omnimux.ai/v1/'),
      'https://omnimux.ai/api/research/v1/media?p=bilibili&t=image&s=sig',
    )

    // Reject cross-origin, protocol-relative, credentialed, or unexpected path targets
    assert.equal(resolveResearchMediaUrl('https://evil.example/api/research/v1/media?s=sig', 'https://omnimux.ai'), '')
    assert.equal(resolveResearchMediaUrl('//evil.example/api/research/v1/media?s=sig', 'https://omnimux.ai'), '')
    assert.equal(resolveResearchMediaUrl('https://user:pass@omnimux.ai/api/research/v1/media', 'https://omnimux.ai'), '')
    assert.equal(resolveResearchMediaUrl('/api/other/route?s=sig', 'https://omnimux.ai'), '')
    assert.equal(resolveResearchMediaUrl('http://127.0.0.1/api/research/v1/media', 'https://omnimux.ai'), '')
  })

  it('normalizes upstream Research Video DTO into inspiration & workflow compatible fields', () => {
    const normalized = normalizeResearchVideoPayload(
      {
        platform: 'wechat_channels',
        id: 'AB6yttD4dj',
        url: 'https://weixin.qq.com/sph/AB6yttD4dj',
        title: '视频号样片',
        description: '视频号样片正文描述',
        author_name: '创作者甲',
        author_handle: '@creator_a',
        published_at: '2026-12-01T10:00:00Z',
        duration_sec: 28,
        likes: 120,
        comments: 14,
        shares: 9,
        collects: 31,
        cover_url: '/api/research/v1/media?p=wechat_channels&t=image&s=cov',
        download_url: '/api/research/v1/media?p=wechat_channels&t=video&s=dl',
        stream_url: '/api/research/v1/media?p=wechat_channels&t=video&s=st',
        selected_quality: '720p',
        width: 720,
        height: 1280,
        codec: 'h264',
        bitrate_kbps: 1400,
        file_size_bytes: 4_800_000,
        variants: [
          {
            quality: '720p',
            label: '720p',
            download_url: '/api/research/v1/media?p=wechat_channels&t=video&s=dl',
            stream_url: '/api/research/v1/media?p=wechat_channels&t=video&s=st',
            width: 720,
            height: 1280,
            codec: 'h264',
            bitrate_kbps: 1400,
          },
          {
            quality: 'evil',
            download_url: 'https://evil.example/api/research/v1/media?t=video',
            stream_url: 'https://evil.example/api/research/v1/media?t=video',
          },
        ],
        warnings: [],
        import_id: 'imp_123',
      },
      { siteBaseUrl: 'https://omnimux.ai' },
    )

    assert.equal(normalized.platform, 'wechat-channels')
    assert.equal(normalized.id, 'AB6yttD4dj')
    assert.equal(normalized.url, 'https://weixin.qq.com/sph/AB6yttD4dj')
    assert.equal(normalized.title, '视频号样片')
    assert.equal(normalized.text, '视频号样片正文描述')
    assert.equal(normalized.desc, '视频号样片正文描述')
    assert.equal(normalized.cover_url, 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=image&s=cov')
    assert.equal(normalized.download_url, 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=video&s=dl')
    assert.equal(normalized.video_url, 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=video&s=dl')
    assert.equal(normalized.stream_url, 'https://omnimux.ai/api/research/v1/media?p=wechat_channels&t=video&s=st')
    assert.equal(normalized.duration, 28)
    assert.deepEqual(normalized.author, {
      name: '创作者甲',
      nickname: '创作者甲',
      handle: 'creator_a',
      username: 'creator_a',
      screen_name: 'creator_a',
    })
    assert.deepEqual(normalized.stats, { likes: 120, comments: 14, shares: 9, collects: 31 })
    assert.equal(normalized.video_versions.length, 1)
    assert.equal(normalized.video_versions[0].bitrate, 1_400_000)
    assert.equal(normalized.video_versions[0].content_type, 'video/mp4')
  })

  it('calls POST /api/research/v1/video via withPat and enforces PAT + quota + abort contracts', async () => {
    const requests = []
    const client = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => '',
      resolveAccess: async () => ({ token: 'pat-tok', userId: 42 }),
      fetcher: async (url, init) => {
        requests.push({ url, init })
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: {
              platform: 'wechat_channels',
              id: 'AB6yttD4dj',
              url: 'https://weixin.qq.com/sph/AB6yttD4dj',
              title: '实测微信视频号',
              cover_url: '/api/research/v1/media?p=wechat_channels&t=image&s=c',
              download_url: '/api/research/v1/media?p=wechat_channels&t=video&s=d',
              stream_url: '/api/research/v1/media?p=wechat_channels&t=video&s=s',
            },
          }),
        }
      },
    })

    assert.equal(client.siteBaseUrl, 'https://site.example')
    const result = await fetchResearchVideo(client, {
      platform: 'wechat-channels',
      url: '看看这个视频 https://weixin.qq.com/sph/AB6yttD4dj ！',
    })

    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, 'https://site.example/api/research/v1/video')
    assert.equal(requests[0].init.headers.authorization, 'Bearer pat-tok')
    assert.equal(requests[0].init.headers['New-Api-User'], '42')
    assert.deepEqual(JSON.parse(requests[0].init.body), {
      url: 'https://weixin.qq.com/sph/AB6yttD4dj',
      quality: 'highest',
    })
    assert.equal(result.source, 'research-video')
    assert.equal(result.platform, 'wechat-channels')
    assert.equal(result.data.download_url, 'https://site.example/api/research/v1/media?p=wechat_channels&t=video&s=d')

    const unauthClient = createOfficialClient({
      siteBaseUrl: 'https://site.example',
      resolveApiKey: () => '',
      resolveAccess: async () => ({ token: '' }),
    })
    await assert.rejects(
      () => fetchResearchVideo(unauthClient, { platform: 'bilibili', url: 'https://www.bilibili.com/video/BV1xx411c7mD' }),
      (err) => err instanceof OmnimuxError && err.code === 'needs-omnimux',
    )

    const aborted = new AbortController()
    const reason = new Error('cancelled')
    aborted.abort(reason)
    await assert.rejects(
      () => fetchResearchVideo(client, { url: 'https://weixin.qq.com/sph/AB6yttD4dj' }, { signal: aborted.signal }),
      (err) => err === reason,
    )
  })

  it('omits undefined and non-finite numeric fields from normalized variants and video_versions', () => {
    const cases = [
      {
        name: 'variant with missing numeric metadata',
        dto: {
          platform: 'x',
          id: '200001',
          url: 'https://x.com/sample/status/200001',
          variants: [
            {
              quality: 'sd',
              download_url: '/api/research/v1/media?p=x&t=video&s=sig1',
              stream_url: '/api/research/v1/media?p=x&t=video&s=sig1',
              bitrate_kbps: 'bad',
            },
          ],
        },
        absentKeys: ['width', 'height', 'bitrate_kbps', 'bitrate', 'file_size_bytes'],
      },
      {
        name: 'top-level fallback video_versions with overflowing bitrate and -0 width',
        dto: {
          platform: 'x',
          id: '200002',
          url: 'https://x.com/sample/status/200002',
          download_url: '/api/research/v1/media?p=x&t=video&s=sig2',
          width: -0,
          height: null,
          bitrate_kbps: 1e308,
          file_size_bytes: Number.POSITIVE_INFINITY,
        },
        absentKeys: ['height', 'bitrate', 'file_size_bytes'],
      },
    ]

    for (const item of cases) {
      const normalized = normalizeResearchVideoPayload(item.dto, { siteBaseUrl: 'https://omnimux.ai' })
      assert.equal(isLosslessJson(normalized), true, `${item.name} must be lossless JSON`)
      assert.equal(normalized.video_versions.length, 1, item.name)
      const version = normalized.video_versions.at(0)
      for (const key of item.absentKeys) {
        assert.equal(Object.hasOwn(version, key), false, `${item.name} must omit ${key}`)
      }
      if (item.dto.width !== undefined) {
        assert.equal(Object.is(version.width, 0), true, `${item.name} must normalize -0 width to 0`)
        assert.equal(Object.is(normalized.width, 0), true, `${item.name} must normalize -0 top-level width to 0`)
      }
    }
  })

  it('maps channel-unavailable failures from withPat and 200 envelopes to dedicated research-video copy while preserving quota and generic errors', async () => {
    const dedicatedMessage = '社媒视频解析通道暂不可用，请稍后重试'
    const makeClient = (status, body) => createOfficialClient({
      siteBaseUrl: 'https://site.example',
      apiBaseUrl: 'https://api.example',
      resolveApiKey: () => '',
      resolveAccess: async () => ({ token: 'pat-tok', userId: 42 }),
      fetcher: async () => Response.json(body, { status }),
    })

    const channelCases = [
      {
        label: 'withPat 503 distributor',
        status: 503,
        expectedStatus: 503,
        body: { error: { message: '当前分组 auto 下模型 research-video 无可用渠道 (distributor)' } },
      },
      {
        label: 'withPat 502 vendor balance',
        status: 502,
        expectedStatus: 502,
        body: { error: { type: 'apimart_error', message: '[token_id=12345] insufficient balance' } },
      },
      {
        label: 'HTTP 200 distributor envelope',
        status: 200,
        expectedStatus: 503,
        body: { success: false, error: { message: '当前分组 auto 下模型 research-video 无可用渠道 (distributor)' } },
      },
      {
        label: 'HTTP 200 vendor balance envelope',
        status: 200,
        expectedStatus: 503,
        body: { success: false, error: { type: 'apimart_error', message: '[token_id=12345] insufficient balance' } },
      },
    ]

    for (const tc of channelCases) {
      const client = makeClient(tc.status, tc.body)
      await assert.rejects(
        () => fetchResearchVideo(client, {
          platform: 'xiaohongshu',
          url: 'https://www.xiaohongshu.com/explore/sample123',
        }),
        (err) => {
          assert.ok(err instanceof OmnimuxError, `${tc.label}: expected OmnimuxError`)
          assert.equal(err.code, 'CHANNEL_UNAVAILABLE', tc.label)
          assert.equal(err.status, tc.expectedStatus, tc.label)
          assert.equal(err.retryable, true, tc.label)
          assert.equal(err.message, dedicatedMessage, tc.label)
          assert.equal(err.message.includes('模型'), false, tc.label)
          assert.equal(err.message.includes('换一个'), false, tc.label)
          return true
        },
      )
    }

    const quotaEnvelopeClient = makeClient(200, {
      success: false,
      error: { code: 'insufficient_user_quota', message: '预扣费额度失败' },
    })
    await assert.rejects(
      () => fetchResearchVideo(quotaEnvelopeClient, {
        platform: 'douyin',
        url: 'https://www.douyin.com/video/7000000000000000001',
      }),
      (err) => {
        assert.ok(err instanceof OmnimuxError)
        assert.equal(err.code, 'quota-exceeded')
        assert.notEqual(err.message, dedicatedMessage)
        return true
      },
    )

    const genericEnvelopeClient = makeClient(200, {
      success: false,
      error: { message: 'video unavailable for region' },
    })
    await assert.rejects(
      () => fetchResearchVideo(genericEnvelopeClient, {
        platform: 'douyin',
        url: 'https://www.douyin.com/video/7000000000000000001',
      }),
      (err) => {
        assert.ok(err instanceof OmnimuxError)
        assert.equal(err.code, 'omnimux-request-failed')
        assert.equal(err.message, '请求失败。')
        assert.notEqual(err.message, dedicatedMessage)
        return true
      },
    )

    const userQuota402Client = makeClient(402, {
      error: { type: 'new_api_error', message: 'insufficient balance' },
    })
    await assert.rejects(
      () => fetchResearchVideo(userQuota402Client, {
        platform: 'bilibili',
        url: 'https://www.bilibili.com/video/BV1xx411c7mD',
      }),
      (err) => {
        assert.ok(err instanceof OmnimuxError)
        assert.equal(err.code, 'quota-exceeded')
        assert.equal(err.status, 402)
        return true
      },
    )
  })
})
