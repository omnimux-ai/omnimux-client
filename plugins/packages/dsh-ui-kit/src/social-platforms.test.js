import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CANONICAL_PLATFORMS,
  PLATFORM_BRAND_META,
  getPlatformMeta,
  normalizePlatformId,
  toAnalyticsPlatformId,
} from './social-platforms.js'

describe('dsh-ui-kit social-platforms', () => {
  it('normalizes aliases deterministically between twitter/x and wechat_channels/wechat-channels', () => {
    assert.deepEqual([...CANONICAL_PLATFORMS], ['tiktok', 'instagram', 'youtube', 'x', 'facebook'])
    assert.equal(normalizePlatformId('twitter'), 'x')
    assert.equal(normalizePlatformId('  TWITTER '), 'x')
    assert.equal(normalizePlatformId('X'), 'x')
    assert.equal(normalizePlatformId('wechat_channels'), 'wechat-channels')
    assert.equal(normalizePlatformId('wechat_video'), 'wechat-channels')
    assert.equal(normalizePlatformId('TikTok'), 'tiktok')
    assert.equal(normalizePlatformId(null), '')

    assert.equal(toAnalyticsPlatformId('x'), 'twitter')
    assert.equal(toAnalyticsPlatformId('twitter'), 'twitter')
    assert.equal(toAnalyticsPlatformId('tiktok'), 'tiktok')
    assert.equal(toAnalyticsPlatformId('Instagram'), 'instagram')
  })

  it('returns documented brand colors without undefined --dsw-platform-* tokens', () => {
    for (const id of CANONICAL_PLATFORMS) {
      const meta = getPlatformMeta(id)
      assert.equal(meta.id, id)
      assert.equal(meta.color.includes('--dsw-platform-'), false)
      assert.ok(PLATFORM_BRAND_META[id])
    }
    assert.equal(getPlatformMeta('twitter').id, 'x')
    assert.equal(getPlatformMeta('unknown-net').tone, 'accent')
    assert.equal(getPlatformMeta('').id, 'unknown')
  })
})
