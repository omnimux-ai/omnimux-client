import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PLATFORM_DRAFT_SUPPORTED, SUPPORTED_PLATFORMS } from '../constants.js'
import { createAdapterRegistry } from './adapters/registry.js'

const DRAFT_SUCCESS_BANNER = {
  douyin: { url: 'https://creator.douyin.com/creator-micro/content/manage', text: '草稿保存成功' },
  xhs: { url: 'https://creator.xiaohongshu.com/new/note-manager', text: '已存草稿' },
  tiktok: { url: 'https://www.tiktok.com/tiktokstudio/content', text: 'Saved to drafts' },
  'wechat-channels': { url: 'https://channels.weixin.qq.com/platform/post/list', text: '已保存草稿' },
  bilibili: { url: 'https://member.bilibili.com/platform/upload-manager/article', text: '已存草稿' },
  kuaishou: { url: 'https://cp.kuaishou.com/article/manage/video', text: '已保存草稿' },
}

function makeDraftSafetyHarness(platform, { allowDraftButton = true } = {}) {
  const clicks = []
  let savedClicked = false
  const publishCoord = { x: 999, y: 999 }
  const draftCoord = { x: 320, y: 420 }

  const cdp = {
    async evalMain() {
      if (savedClicked) return { ...DRAFT_SUCCESS_BANNER[platform], title: 'Creator' }
      return { url: `https://${platform}.example/upload`, title: 'Studio', text: '' }
    },
    async evalAllFrames(expr) {
      if (expr.includes('automatic content checks') || expr.includes('got it|not now|dismiss')) {
        return [{ frameId: 'f1', value: null }]
      }
      if (expr.includes('return { found: true, text: String(el.innerText')) {
        return [{ frameId: 'f1', value: { found: true, text: 'Draft caption' } }]
      }
      // Only match main action draft button probe, not post-click confirmation dialogs
      const isModalConfirmQuery = expr.includes('[role="dialog"]') || expr.includes('TUXModal')
      const isDraftQuery = !isModalConfirmQuery && /草稿|save draft|暂存离开/i.test(expr)
      if (isDraftQuery && allowDraftButton) {
        assert.ok(
          expr.includes('excludeRe') || expr.includes('excludeSource') || expr.includes('发布') || expr.includes('post'),
          `${platform} draft query must explicitly exclude publish labels`,
        )
        return [{
          frameId: 'f1',
          value: {
            buttonState: 'enabled',
            found: true,
            button: { ...draftCoord, text: '存草稿' },
            x: draftCoord.x,
            y: draftCoord.y,
            text: '存草稿',
          },
        }]
      }
      // Simulate disabled/missing draft button when allowDraftButton === false (only Publish exists)
      return [{
        frameId: 'f1',
        value: { buttonState: 'missing', button: null, found: false, phaseText: '', text: '' },
      }]
    },
    async clickPoint(x, y) {
      clicks.push({ x, y })
      if (x === publishCoord.x && y === publishCoord.y) {
        throw new Error(`FAIL-CLOSED VIOLATION: Publish button clicked in draft mode for ${platform}`)
      }
      if (x === draftCoord.x && y === draftCoord.y) {
        savedClicked = true
      }
    },
    async captureScreenshot() {
      return Buffer.from('ok').toString('base64')
    },
    async dispose() {},
  }

  return {
    cdp,
    clicks,
    driver: {
      readPage: async () => ({ url: `https://${platform}.example/upload`, title: 'Studio', text: '' }),
      openCdpPage: async () => cdp,
    },
  }
}

describe('6-platform creator draft mode & Fail-Closed publish exclusion', () => {
  it('saves via explicit draft buttons on the 6 supported platforms and rejects unsupported platforms', async () => {
    const registry = createAdapterRegistry()

    for (const platform of SUPPORTED_PLATFORMS) {
      const adapter = registry.get(platform)
      const isSupported = PLATFORM_DRAFT_SUPPORTED.includes(platform)
      assert.equal(adapter.capabilities.supportsPlatformDraft, isSupported)

      if (!isSupported) {
        const res = await adapter.savePlatformDraft({
          driver: { readPage: async () => ({ url: adapter.studioUrl, text: '' }) },
          account: { profileId: `p_${platform}` },
          record: { id: `rec_${platform}`, mode: 'video', publishAction: 'platform_draft' },
        })
        assert.equal(res.ok, false)
        assert.equal(res.status, 'failed')
        assert.equal(res.reasonCode, 'platform_draft_unsupported')
        continue
      }

      // 1. Happy path: draft button clicked -> saved_to_platform_draft
      const okHarness = makeDraftSafetyHarness(platform, { allowDraftButton: true })
      const okRes = await adapter.savePlatformDraft({
        driver: okHarness.driver,
        account: { profileId: `p_${platform}` },
        record: { id: `rec_${platform}`, mode: 'video', caption: 'Draft caption', publishAction: 'platform_draft' },
        cdpSession: okHarness.cdp,
        uploadTimeoutMs: 250,
      })
      assert.equal(okRes.ok, true)
      assert.equal(okRes.status, 'saved_to_platform_draft')
      assert.deepEqual(okHarness.clicks, [{ x: 320, y: 420 }])

      // 2. Fail-Closed when draft button is missing even though publish exists -> zero clicks, explicit failure
      const noDraftHarness = makeDraftSafetyHarness(platform, { allowDraftButton: false })
      const noDraftRes = await adapter.savePlatformDraft({
        driver: noDraftHarness.driver,
        account: { profileId: `p_${platform}` },
        record: { id: `rec_${platform}_missing`, mode: 'video', caption: 'Draft caption', publishAction: 'platform_draft' },
        cdpSession: noDraftHarness.cdp,
        uploadTimeoutMs: 60,
      })
      assert.equal(noDraftRes.ok, false)
      assert.equal(noDraftRes.status, 'failed')
      assert.equal(noDraftHarness.clicks.length, 0)
    }

    // 2. Bilibili image/text dynamic mode has no creator draft box -> fails closed with platform_draft_unsupported
    const bili = registry.get('bilibili')
    const biliDyn = await bili.savePlatformDraft({
      driver: { readPage: async () => ({ url: bili.studioUrl, text: '' }) },
      account: { profileId: 'p_bili' },
      record: { id: 'rec_bili_img', mode: 'image', publishAction: 'platform_draft' },
      cdpSession: makeDraftSafetyHarness('bilibili').cdp,
    })
    assert.equal(biliDyn.ok, false)
    assert.equal(biliDyn.reasonCode, 'platform_draft_unsupported')
  })
})
