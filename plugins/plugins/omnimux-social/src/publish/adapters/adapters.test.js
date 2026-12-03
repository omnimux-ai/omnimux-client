import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SUPPORTED_PLATFORMS } from '../../constants.js'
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
      const injRes = await adapter.injectDraft({
        driver: h.driver,
        account: { profileId: `p_${plat}` },
        record: { id: `pub_${plat}`, caption: 'Test', visibility: 'private', headless: true },
        cdpSession: h.cdp,
      })
      assert.equal(injRes.status, 'failed')
      assert.equal(injRes.reasonCode, 'visibility_unsupported')
    }
  })
})
