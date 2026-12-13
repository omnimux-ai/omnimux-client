import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SUPPORTED_PLATFORMS } from '../../constants.js'
import { isDedicatedImageFileInput, uploadStagedCover } from './common.js'
import { createAdapterRegistry } from './registry.js'

function makeCdpHarness({
  url = 'https://www.tiktok.com/tiktokstudio/upload?from=webapp',
  text = '',
  hasFileInput = true,
  hasEditor = true,
  visLabel = 'Followers',
  afterVisLabel = 'Only you',
  hasPostBtn = true,
  postUrlAfterClick = 'https://www.tiktok.com/tiktokstudio/content',
  postTextAfterClick = 'Your video is being uploaded',
  shadowClickResult = true,
} = {}) {
  const clicks = []
  const typed = []
  const uploadedFiles = []
  let currentUrl = url
  let currentText = text
  let currentVis = visLabel
  let dropdownOpen = false
  let shadowCalls = 0

  let scrollSeen = false

  const cdp = {
    async findFileInput() {
      return hasFileInput ? { nodeId: 10, accept: 'video/mp4' } : null
    },
    async setFileInputFiles(_nodeId, files) {
      uploadedFiles.push(...files)
    },
    async evalMain(expr) {
      if (expr.includes('location.href')) {
        return { url: currentUrl, title: 'Studio', text: currentText }
      }
      return null
    },
    async evalAllFrames(expr) {
      if (expr.includes('button[role="combobox"]')) {
        if (expr.includes('scrollIntoView')) scrollSeen = true
        return [{ frameId: 'f1', value: { found: true, text: currentVis, x: 200, y: 300 } }]
      }
      if (expr.includes('[data-e2e*="caption"]')) {
        return [{ frameId: 'f1', value: hasEditor }]
      }
      if (expr.includes('post_video_button')) {
        return [{ frameId: 'f1', value: hasPostBtn ? { x: 400, y: 500, text: 'Post' } : null }]
      }
      if (expr.includes('role="radio"')) {
        return [{ frameId: 'f1', value: currentVis === afterVisLabel }]
      }
      if (expr.includes('querySelectorAll')) {
        if (expr.includes('[role="option"]') && !dropdownOpen) return []
        if (expr.includes('got it')) return []
        if (expr.includes('only you') && dropdownOpen) {
          return [{ frameId: 'f1', value: { found: true, text: afterVisLabel, x: 200, y: 340 } }]
        }
        if (expr.includes('post|发布') && expr.includes('requireEnabled = true') && hasPostBtn) {
          return [{ frameId: 'f1', value: { found: true, text: '发布', x: 420, y: 510 } }]
        }
        return []
      }
      if (expr.includes('Boolean(document.querySelector')) {
        return [{ frameId: 'f1', value: hasEditor }]
      }
      return []
    },
    async clickPoint(x, y) {
      clicks.push({ x, y })
      if (x === 200 && y === 300) dropdownOpen = true
      if (x === 200 && y === 340) {
        currentVis = afterVisLabel
        dropdownOpen = false
      }
      if ((x === 400 && y === 500) || (x === 420 && y === 510)) {
        currentUrl = postUrlAfterClick
        currentText = postTextAfterClick
      }
    },
    async clearAndInsertText(_frameId, x, y, val) {
      typed.push({ x, y, val })
    },
    async clickShadowButton() {
      shadowCalls += 1
      if (shadowClickResult) {
        currentUrl = postUrlAfterClick
        currentText = postTextAfterClick
      }
      return shadowClickResult
    },
    async captureScreenshot() {
      return Buffer.from('jpg').toString('base64')
    },
    async dispose() {},
  }

  const driver = {
    debugDir: null,
    openUrl: async () => ({ ok: true }),
    readPage: async () => ({ url: currentUrl, title: 'Studio', text: currentText }),
    openCdpPage: async () => cdp,
  }

  return {
    cdp,
    driver,
    getClicks: () => clicks,
    getTyped: () => typed,
    getUploadedFiles: () => uploadedFiles,
    getShadowCalls: () => shadowCalls,
    getScrollSeen: () => scrollSeen,
  }
}

describe('10-Platform Publish Adapters & Isolated CDP Safety Guards', () => {
  it('registers all 10 platforms cleanly and normalizes historical aliases', () => {
    const registry = createAdapterRegistry()
    const caps = registry.listCapabilities()
    assert.deepEqual(caps.map((c) => c.platform), [...SUPPORTED_PLATFORMS])
    assert.equal(registry.get('twitter').platform, 'x')
    assert.equal(registry.get('xiaohongshu').platform, 'xhs')
    assert.equal(registry.get('rednote').platform, 'xhs')
    assert.equal(registry.get('shipinhao').platform, 'wechat-channels')
    assert.equal(registry.get('bili').platform, 'bilibili')
  })

  it('executes TikTok CDP upload, enforces non-public visibility guard before submit, and locks timeout after click as uncertain', async () => {
    const registry = createAdapterRegistry()
    const tiktok = registry.get('tiktok')

    // 1. Happy path with strict Only you selection
    const okHarness = makeCdpHarness()
    const inj = await tiktok.injectDraft({
      driver: okHarness.driver,
      account: { profileId: 'p_tt' },
      record: {
        id: 'pub_1',
        caption: 'Live clean-room caption',
        tags: ['omnimux'],
        visibility: 'private',
        headless: true,
        media: [{ kind: 'video', objectPath: '/tmp/v.mp4' }],
      },
    })
    assert.equal(inj.status, 'awaiting_confirm')
    assert.equal(okHarness.getScrollSeen(), true)
    assert.deepEqual(okHarness.getUploadedFiles(), ['/tmp/v.mp4'])

    const sub = await tiktok.submitDraft({
      driver: okHarness.driver,
      account: { profileId: 'p_tt' },
      record: { id: 'pub_1', visibility: 'private', headless: true },
      cdpSession: okHarness.cdp,
    })
    assert.equal(sub.status, 'published')

    // 2. Visibility guard mismatch aborts cleanly BEFORE clicking Post (failed, NOT uncertain)
    const badVisHarness = makeCdpHarness({ visLabel: 'Everyone', afterVisLabel: 'Everyone' })
    const aborted = await tiktok.submitDraft({
      driver: badVisHarness.driver,
      account: { profileId: 'p_tt' },
      record: { id: 'pub_2', visibility: 'private', headless: true },
      cdpSession: badVisHarness.cdp,
    })
    assert.equal(aborted.status, 'failed')
    assert.equal(aborted.reasonCode, 'visibility_guard_failed')
    assert.equal(aborted.ambiguousAfterSubmit, false)
    assert.equal(badVisHarness.getClicks().length, 0)

    // 3. Challenge banner after clicking Post locks to uncertain (NEVER retried blindly)
    const challengeAfterHarness = makeCdpHarness({
      visLabel: 'Only you',
      afterVisLabel: 'Only you',
      postUrlAfterClick: 'https://www.tiktok.com/verify',
      postTextAfterClick: 'Verify you are human captcha',
    })
    const unc = await tiktok.submitDraft({
      driver: challengeAfterHarness.driver,
      account: { profileId: 'p_tt' },
      record: { id: 'pub_3', visibility: 'private', headless: true },
      cdpSession: challengeAfterHarness.cdp,
    })
    assert.equal(unc.status, 'uncertain')
    assert.equal(unc.ambiguousAfterSubmit, true)
  })

  it('invokes closed shadow-root click on XHS-PUBLISH-BTN and enforces visibility_unsupported on public-only studios', async () => {
    const registry = createAdapterRegistry()
    const xhs = registry.get('xhs')
    const xhsHarness = makeCdpHarness({
      url: 'https://creator.xiaohongshu.com/publish/publish',
      postUrlAfterClick: 'https://creator.xiaohongshu.com/new/note-manager',
      postTextAfterClick: '发布成功',
    })
    const subXhs = await xhs.submitDraft({
      driver: xhsHarness.driver,
      account: { profileId: 'p_xhs' },
      record: { id: 'pub_xhs', visibility: 'public', headless: true },
      cdpSession: xhsHarness.cdp,
    })
    assert.equal(subXhs.status, 'published')
    assert.equal(xhsHarness.getShadowCalls(), 1)

    for (const plat of ['x', 'instagram', 'wechat-channels']) {
      const adapter = registry.get(plat)
      const h = makeCdpHarness({ url: adapter.studioUrl })
      for (const vis of ['private', 'friends', 'unlisted']) {
        const injRes = await adapter.injectDraft({
          driver: h.driver,
          account: { profileId: `p_${plat}` },
          record: { id: `pub_${plat}_${vis}`, caption: 'Test', visibility: vis, headless: true },
          cdpSession: h.cdp,
        })
        assert.equal(injRes.status, 'failed')
        assert.equal(injRes.reasonCode, 'visibility_unsupported')

        const subRes = await adapter.submitDraft({
          driver: h.driver,
          account: { profileId: `p_${plat}` },
          record: { id: `pub_${plat}_${vis}`, visibility: vis, headless: true },
          cdpSession: h.cdp,
        })
        assert.equal(subRes.status, 'failed')
        assert.equal(subRes.reasonCode, 'visibility_unsupported')
      }
    }

    // Bilibili strictly enforces visibility_unsupported on non-public dynamic posts and unsupported video visibility values
    const bili = registry.get('bilibili')
    const biliHarness = makeCdpHarness({ url: bili.studioUrl })
    for (const mode of ['image', 'text']) {
      for (const vis of ['private', 'friends', 'unlisted']) {
        const res = await bili.injectDraft({
          driver: biliHarness.driver,
          account: { profileId: 'p_bili' },
          record: { id: `bili_${mode}_${vis}`, mode, caption: 'Test', visibility: vis, headless: true },
          cdpSession: biliHarness.cdp,
        })
        assert.equal(res.status, 'failed')
        assert.equal(res.reasonCode, 'visibility_unsupported')
      }
    }
    for (const vis of ['friends', 'unlisted']) {
      const vidRes = await bili.injectDraft({
        driver: biliHarness.driver,
        account: { profileId: 'p_bili' },
        record: { id: `bili_video_${vis}`, mode: 'video', caption: 'Test', visibility: vis, headless: true },
        cdpSession: biliHarness.cdp,
      })
      assert.equal(vidRes.status, 'failed')
      assert.equal(vidRes.reasonCode, 'visibility_unsupported')
    }

    // Facebook post-submit checks localized error/challenge cleanly -> uncertain instead of false published
    const fb = registry.get('facebook')
    const fbErrHarness = makeCdpHarness({
      url: fb.studioUrl,
      visLabel: 'Only me',
      afterVisLabel: 'Only me',
      postUrlAfterClick: fb.studioUrl,
      postTextAfterClick: '发布失败，请稍后重试',
    })
    fbErrHarness.cdp.evalAllFrames = async (expr) => {
      if (expr.includes('only me')) {
        return [{ frameId: 'f1', value: { found: true, text: 'Only me', x: 100, y: 100 } }]
      }
      if (expr.includes('^(post|发布)$')) {
        if (fbErrHarness.getClicks().some((c) => c.x === 420 && c.y === 510)) return []
        return [{ frameId: 'f1', value: { found: true, text: '发布', x: 420, y: 510 } }]
      }
      return []
    }
    const fbRes = await fb.submitDraft({
      driver: fbErrHarness.driver,
      account: { profileId: 'p_fb' },
      record: { id: 'pub_fb_err', visibility: 'private', headless: true },
      cdpSession: fbErrHarness.cdp,
    })
    assert.equal(fbRes.status, 'uncertain')
    assert.equal(fbRes.reasonCode, 'post_submit_error')
    assert.equal(fbRes.ambiguousAfterSubmit, true)
  })

  it('isDedicatedImageFileInput & uploadStagedCover only upload to dedicated image inputs and never overwrite video/mixed inputs', async () => {
    assert.equal(isDedicatedImageFileInput(null), false)
    assert.equal(isDedicatedImageFileInput({ nodeId: 1, accept: '' }), false)
    assert.equal(isDedicatedImageFileInput({ nodeId: 2, accept: 'video/mp4,.mp4' }), false)
    assert.equal(isDedicatedImageFileInput({ nodeId: 3, accept: 'video/mp4,image/png' }), false)
    assert.equal(isDedicatedImageFileInput({ nodeId: 4, accept: 'image/jpeg,image/png' }), true)
    assert.equal(isDedicatedImageFileInput({ nodeId: 5, accept: '.jpg,.png,.webp' }), true)

    const mockCover = { objectPath: '/mock/staged/cover.jpg', kind: 'image' }

    // 1. Unsafe inputs (video-only, mixed video+image, or missing accept) MUST be skipped safely without calling setFileInputFiles
    for (const unsafeInput of [
      { nodeId: 11, accept: 'video/*' },
      { nodeId: 12, accept: 'video/mp4,image/jpeg' },
      { nodeId: 13, accept: '' },
    ]) {
      const setCalls = []
      const res = await uploadStagedCover({
        async findFileInput() { return unsafeInput },
        async setFileInputFiles(nodeId, files) { setCalls.push({ nodeId, files }) },
        async evalAllFrames() { return [] },
        async clickPoint() {},
      }, mockCover, { timeoutMs: 250 })
      assert.equal(res.uploaded, false)
      assert.equal(res.skipped, true)
      assert.equal(setCalls.length, 0)
    }

    // 2. Dedicated image-only input succeeds even when preferImage without strictImageOnly would match an earlier mixed input
    const dedicatedCalls = []
    const okRes = await uploadStagedCover({
      async findFileInput({ preferImageOnly }) {
        return preferImageOnly
          ? { nodeId: 42, accept: 'image/jpeg,image/png,.webp' }
          : { nodeId: 12, accept: 'video/mp4,image/jpeg' }
      },
      async setFileInputFiles(nodeId, files) { dedicatedCalls.push({ nodeId, files }) },
      async evalAllFrames() { return [] },
      async clickPoint() {},
    }, mockCover, { confirmPattern: '', timeoutMs: 250 })
    assert.equal(okRes.uploaded, true)
    assert.equal(okRes.nodeId, 42)
    assert.deepEqual(dedicatedCalls, [{ nodeId: 42, files: ['/mock/staged/cover.jpg'] }])
  })
})
