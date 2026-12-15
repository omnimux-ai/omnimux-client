import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  EXTENDED_SOCIAL_PLATFORMS,
  SOCIAL_PLATFORM_ICONS,
  getPlatformIconSpec,
} from './social-platforms.js'

describe('dsh-ui-kit/social-platforms icon SSOT', () => {
  it('provides distinct frozen badge & mono icon specs for all 10 extended platforms plus unknown fallback', () => {
    const seenMonoSignatures = new Set()
    const seenBadgeSignatures = new Set()

    for (const id of EXTENDED_SOCIAL_PLATFORMS) {
      const spec = getPlatformIconSpec(id)
      assert.equal(spec.id, id)
      assert.ok(SOCIAL_PLATFORM_ICONS[id])
      assert.ok(typeof spec.badgeBackground === 'string' && spec.badgeBackground.length > 0)
      assert.ok(['light', 'dark', 'brand'].includes(spec.badgeSurface))
      assert.ok(['dark', 'light'].includes(spec.badgeGlyphColor))
      assert.ok(spec.badgeGlyphScale > 0.5 && spec.badgeGlyphScale <= 1)
      assert.ok(spec.badge.elements.length >= 1)
      assert.ok(spec.mono.elements.length >= 1)

      const monoSig = JSON.stringify(spec.mono)
      const badgeSig = JSON.stringify({ bg: spec.badgeBackground, badge: spec.badge })
      assert.equal(seenMonoSignatures.has(monoSig), false, `${id} mono vector must not duplicate another platform`)
      assert.equal(seenBadgeSignatures.has(badgeSig), false, `${id} badge visual must not duplicate another platform`)
      seenMonoSignatures.add(monoSig)
      seenBadgeSignatures.add(badgeSig)
    }

    assert.equal(SOCIAL_PLATFORM_ICONS.unknown.badgeBackground, null)
    assert.equal(SOCIAL_PLATFORM_ICONS.unknown.badgeSurface, 'neutral')
    assert.equal(SOCIAL_PLATFORM_ICONS.unknown.badgeGlyphColor, 'inherit')
  })

  it('clearly differentiates TikTok (light badge + dark core) from Douyin (dark badge + light core)', () => {
    const tt = getPlatformIconSpec('tiktok')
    const dy = getPlatformIconSpec('douyin')

    assert.equal(tt.badgeSurface, 'light')
    assert.equal(tt.badgeBackground, '#FFFFFF')
    assert.equal(tt.badgeGlyphColor, 'dark')
    assert.equal(tt.badge.elements[2].attrs.fill, '#111111')

    assert.equal(dy.badgeSurface, 'dark')
    assert.equal(dy.badgeBackground, '#161823')
    assert.equal(dy.badgeGlyphColor, 'light')
    assert.equal(dy.badge.elements[2].attrs.fill, '#FFFFFF')
  })

  it('replaces legacy Xiaohongshu plus-box and WeChat Channels generic circle-play placeholders', () => {
    const xhs = getPlatformIconSpec('xhs')
    assert.equal(xhs.badge.elements.some((el) => el.tag === 'rect'), false)
    assert.equal(xhs.badge.elements.some((el) => el.attrs.d === 'M5.1 8h5.8'), false)
    assert.ok(xhs.badge.elements[0].attrs.d.length > 500)

    const wc = getPlatformIconSpec('wechat-channels')
    assert.equal(wc.badge.elements.some((el) => el.tag === 'circle'), false)
    assert.equal(wc.badge.elements.some((el) => el.attrs.d === 'M6.4 5.9v4.2L10.3 8 6.4 5.9Z'), false)
    assert.ok(wc.badge.elements.some((el) => String(el.attrs.transform || '').includes('rotate(')))

    const yt = getPlatformIconSpec('youtube')
    assert.equal(yt.badgeBackground, '#FF0000')
    assert.equal(yt.badge.elements.length, 1)
    assert.equal(yt.badge.elements[0].attrs.fill, 'currentColor')

    const fb = getPlatformIconSpec('facebook')
    assert.equal(fb.badgeBackground, '#1877F2')
    assert.equal(fb.badge.elements.length, 1)
    assert.equal(fb.badge.elements[0].attrs.fill, 'currentColor')
  })

  it('normalizes regional/historical aliases and safely falls back on unknown or prototype keys', () => {
    assert.equal(getPlatformIconSpec('twitter').id, 'x')
    assert.equal(getPlatformIconSpec('xiaohongshu').id, 'xhs')
    assert.equal(getPlatformIconSpec('rednote').id, 'xhs')
    assert.equal(getPlatformIconSpec('shipinhao').id, 'wechat-channels')
    assert.equal(getPlatformIconSpec('wechat_channels').id, 'wechat-channels')
    assert.equal(getPlatformIconSpec('bili').id, 'bilibili')

    for (const bad of ['', null, undefined, 'threads', 'linkedin', 'constructor', '__proto__', 'toString']) {
      const spec = getPlatformIconSpec(bad)
      assert.equal(spec.id, 'unknown')
      assert.equal(spec.badgeBackground, null)
      assert.equal(spec.badgeSurface, 'neutral')
    }
  })
})
