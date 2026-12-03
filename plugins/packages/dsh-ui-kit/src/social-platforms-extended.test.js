import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EXTENDED_SOCIAL_PLATFORMS,
  PLATFORM_BRAND_META,
  getPlatformMeta,
  normalizePlatformId,
} from './social-platforms.js'

describe('dsh-ui-kit extended social platforms (10 platforms)', () => {
  it('exposes all 10 canonical extended platform IDs and resolves regional aliases', () => {
    assert.deepEqual([...EXTENDED_SOCIAL_PLATFORMS], [
      'tiktok',
      'x',
      'youtube',
      'instagram',
      'facebook',
      'douyin',
      'xhs',
      'kuaishou',
      'wechat-channels',
      'bilibili',
    ])
    assert.equal(normalizePlatformId('shipinhao'), 'wechat-channels')
    assert.equal(normalizePlatformId('channels'), 'wechat-channels')
    assert.equal(normalizePlatformId('xiaohongshu'), 'xhs')
    assert.equal(normalizePlatformId('rednote'), 'xhs')
    assert.equal(normalizePlatformId('bili'), 'bilibili')
  })

  it('provides official brand metadata across all 10 platforms without undefined --dsw-platform-* tokens', () => {
    for (const id of EXTENDED_SOCIAL_PLATFORMS) {
      const meta = getPlatformMeta(id)
      assert.equal(meta.id, id)
      assert.equal(meta.color.includes('--dsw-platform-'), false)
      assert.ok(PLATFORM_BRAND_META[id])
    }
  })
})
