import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  clickVerifiedElement,
  fillEditableFieldVerified,
} from './common.js'
import {
  normalizeComparableText,
  normalizeSingleLineTitle,
  splitGraphemes,
  textsRoughlyMatch,
  truncateUtf16Safe,
  utf16Length,
} from './text-utils.js'
import { createAdapterRegistry } from './registry.js'
import { waitForUploadAndSubmitReady } from './upload-wait.js'

describe('Publish adapter hardening (UTF-16/grapheme safety, occlusion checks, topic Escape, draft modals, Douyin readiness)', () => {
  it('truncates titles and bodies on grapheme boundaries without splitting surrogate pairs or ZWJ emojis', () => {
    const flag = '🇺🇸'
    assert.equal(utf16Length(flag), 4)
    assert.deepEqual(splitGraphemes(`A${flag}B`), ['A', flag, 'B'])
    assert.equal(truncateUtf16Safe(`A${flag}B`, 3), 'A')
    assert.equal(truncateUtf16Safe(`A${flag}B`, 5), `A${flag}`)

    const family = '👨‍👩‍👧‍👦'
    assert.equal(truncateUtf16Safe(`Hi ${family}!`, 5), 'Hi ')
    assert.equal(normalizeSingleLineTitle('Line1\nLine2\r\nLine3', 20), 'Line1 Line2 Line3')

    assert.equal(normalizeComparableText('hello\u200b #AI[话题]#\ufe0f  world'), 'hello #AI world')
    assert.equal(textsRoughlyMatch('hello #AI world', 'hello\u200b #AI[话题]#\nworld'), true)
    assert.equal(textsRoughlyMatch('expected caption', 'different caption'), false)
  })

  it('clickVerifiedElement dismisses overlays and re-queries when occluded', async () => {
    let probeCount = 0
    let dismissed = 0
    const boxClicks = []
    const cdp = {
      async evalAllFrames() {
        probeCount += 1
        if (probeCount === 1) {
          return [{
            frameId: 'f1',
            value: {
              found: true,
              occluded: true,
              tag: 'BUTTON',
              rect: { left: 10, top: 20, width: 80, height: 32 },
              x: 50,
              y: 36,
            },
          }]
        }
        return [{
          frameId: 'f1',
          value: {
            found: true,
            occluded: false,
            tag: 'BUTTON',
            rect: { left: 12, top: 22, width: 80, height: 32 },
            x: 52,
            y: 38,
          },
        }]
      },
      async clickBox(rect) {
        boxClicks.push(rect)
      },
      async clickPoint() {},
    }

    const hit = await clickVerifiedElement(cdp, {
      selectors: ['button'],
      patternSource: '^发布$',
      dismissOverlays: async () => { dismissed += 1 },
    })
    assert.equal(dismissed, 1)
    assert.equal(probeCount, 2)
    assert.equal(boxClicks.length, 1)
    assert.equal(boxClicks[0].left, 12)
    assert.equal(hit.occluded, false)
  })

  it('fillEditableFieldVerified sends physical Escape for # topics and retries once on readback mismatch', async () => {
    const keyCalls = []
    const writes = []
    let readCount = 0
    const cdp = {
      async evalAllFrames() {
        return [{ frameId: 'f1', value: { found: true, x: 10, y: 10, tag: 'DIV' } }]
      },
      async clearAndInsertText(_fid, _x, _y, text) {
        writes.push(text)
      },
      async call(method, params) {
        keyCalls.push({ method, params })
      },
      async evalInFrame() {
        readCount += 1
        return readCount === 1 ? 'truncated garbage' : 'Hello #topic'
      },
    }

    const res = await fillEditableFieldVerified(cdp, ['#post-textarea'], 'Hello #topic', { dismissEscape: true })
    assert.deepEqual(res, { filled: true, verified: true, retried: true })
    assert.equal(writes.length, 2)
    assert.ok(keyCalls.some((k) => k.method === 'Input.dispatchKeyEvent' && k.params.key === 'Escape' && k.params.type === 'keyDown'))
    assert.ok(keyCalls.some((k) => k.method === 'Input.dispatchKeyEvent' && k.params.key === 'Escape' && k.params.type === 'keyUp'))
  })

  it('waitForUploadAndSubmitReady waits during 100%->transcoding gap when readyHintSource is required', async () => {
    let clock = 0
    const res = await waitForUploadAndSubmitReady({
      async evalAllFrames() {
        if (clock < 60) {
          return [{ frameId: 'f1', value: { buttonState: 'enabled', readyMatched: false, button: { x: 1, y: 2, text: '发布' }, text: '100%' } }]
        }
        return [{ frameId: 'f1', value: { buttonState: 'enabled', readyMatched: true, button: { x: 1, y: 2, text: '发布' }, text: '重新上传' } }]
      },
    }, {
      readyHintSource: '重新上传',
      readyFallbackMs: 500,
      stallTimeoutMs: 500,
      maxTotalMs: 500,
      pollIntervalMs: 20,
      settleConfirmMs: 0,
      now: () => clock,
      sleepImpl: async (ms) => { clock += ms },
    })
    assert.equal(res.ok, true)
    assert.ok(clock >= 60)
  })

  it('confirms Xiaohongshu secondary draft-leave modal safely without clicking forbidden buttons', async () => {
    const registry = createAdapterRegistry()
    const xhs = registry.get('xhs')
    const clickedLabels = []
    let modalConfirmed = false
    const cdp = {
      async evalMain(expr) {
        if (String(expr).includes('location.href')) {
          return { url: 'https://creator.xiaohongshu.com/publish/publish', title: 'XHS', text: '' }
        }
        return null
      },
      async evalAllFrames(expr) {
        if (expr.includes('XHS-DRAFT') || expr.includes('暂存离开')) {
          if (expr.includes('forbidRe')) {
            return [{
              frameId: 'f1',
              value: { found: true, label: '暂存离开', tag: 'BUTTON', rect: { left: 100, top: 100, width: 80, height: 32 }, x: 140, y: 116 },
            }]
          }
          if (expr.includes('readyRe')) {
            return [{
              frameId: 'f1',
              value: {
                buttonState: 'enabled',
                readyMatched: true,
                button: { text: '暂存离开', tag: 'BUTTON', rect: { left: 10, top: 10, width: 80, height: 32 }, x: 50, y: 26 },
                text: '',
              },
            }]
          }
          return [{
            frameId: 'f1',
            value: { found: true, text: '暂存离开', tag: 'BUTTON', rect: { left: 10, top: 10, width: 80, height: 32 }, x: 50, y: 26 },
          }]
        }
        if (expr.includes('input[type="file"]')) {
          return [{ frameId: 'f1', value: modalConfirmed }]
        }
        return []
      },
      async clickBox(rect) {
        clickedLabels.push(rect.left === 100 ? 'modal_confirm' : 'draft_btn')
        if (rect.left === 100) modalConfirmed = true
      },
      async clickPoint() {},
    }

    const res = await xhs.savePlatformDraft({
      driver: { readPage: async () => ({ url: 'https://creator.xiaohongshu.com/publish/publish', title: 'XHS', text: '' }) },
      account: { profileId: 'p_xhs' },
      record: { id: 'pub_xhs_d', visibility: 'public', headless: true },
      cdpSession: cdp,
    })
    assert.equal(res.status, 'saved_to_platform_draft')
    assert.deepEqual(clickedLabels, ['draft_btn', 'modal_confirm'])
  })

  it('blocks Douyin before-post validation warnings and confirms /publish-result redirects', async () => {
    const registry = createAdapterRegistry()
    const douyin = registry.get('douyin')

    const blockedRes = await douyin.submitDraft({
      driver: { readPage: async () => ({ url: 'https://creator.douyin.com/creator-micro/content/upload', title: 'DY', text: '' }) },
      account: { profileId: 'p_dy' },
      record: { id: 'pub_dy_b', visibility: 'public', headless: true },
      cdpSession: {
        async evalMain() {
          return { url: 'https://creator.douyin.com/creator-micro/content/upload', title: 'DY', text: '请选择封面后再发布' }
        },
        async evalAllFrames() { return [] },
      },
    })
    assert.equal(blockedRes.status, 'failed')
    assert.equal(blockedRes.reasonCode, 'douyin_before_post_blocked')

    let currentUrl = 'https://creator.douyin.com/creator-micro/content/upload'
    const okRes = await douyin.submitDraft({
      driver: { readPage: async () => ({ url: currentUrl, title: 'DY', text: '' }) },
      account: { profileId: 'p_dy' },
      record: { id: 'pub_dy_ok', mode: 'video', visibility: 'public', headless: true },
      cdpSession: {
        async evalMain() {
          return { url: currentUrl, title: 'DY', text: '' }
        },
        async evalAllFrames() {
          return [{
            frameId: 'f1',
            value: {
              buttonState: 'enabled',
              readyMatched: true,
              button: { text: '发布', tag: 'BUTTON', rect: { left: 20, top: 20, width: 80, height: 32 }, x: 60, y: 36 },
              text: '重新上传',
            },
          }]
        },
        async clickBox() {
          currentUrl = 'https://creator.douyin.com/creator-micro/content/publish-result'
        },
        async clickPoint() {},
      },
    })
    assert.equal(okRes.status, 'published')
    assert.equal(okRes.publishedUrl, 'https://creator.douyin.com/creator-micro/content/publish-result')
  })
})
