import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  createTikTokAdapter,
  dismissTikTokOverlays,
  ensureTikTokCaption,
  isFilenameHashLike,
} from './tiktok.js'

function makeDomTikTokCdp({
  initialCaption = '',
  media = [{ kind: 'video', sha256: 'a'.repeat(64), objectPath: `/tmp/${'a'.repeat(64)}.mp4` }],
  overlays = [],
  overwriteWithHashOnSubmit = false,
  stickyHash = false,
  challengeBeforePost = false,
} = {}) {
  const clicks = []
  const typed = []
  const uploadedFiles = []
  let currentUrl = 'https://www.tiktok.com/tiktokstudio/upload?from=webapp'
  let currentText = ''
  let captionText = initialCaption
  let dropdownOpen = false
  let currentVis = 'Everyone'
  const activeOverlays = overlays.map((o) => ({ ...o }))

  const cdp = {
    async findFileInput() {
      return { nodeId: 12, accept: 'video/mp4' }
    },
    async setFileInputFiles(_nodeId, files) {
      uploadedFiles.push(...files)
    },
    async evalMain(expr) {
      if (expr.includes('location.href')) {
        if (challengeBeforePost && captionText) {
          return { url: currentUrl, title: 'Verify', text: 'Verify you are human captcha' }
        }
        return { url: currentUrl, title: 'TikTok Studio', text: currentText }
      }
      return null
    },
    async evalAllFrames(expr) {
      // 1. Overlays scan
      if (expr.includes('automatic content checks')) {
        for (let i = 0; i < activeOverlays.length; i += 1) {
          const ov = activeOverlays[i]
          if (!ov.open) continue
          return [{ frameId: 'f1', value: { x: ov.dismissX, y: ov.dismissY, label: ov.dismissLabel } }]
        }
        return [{ frameId: 'f1', value: null }]
      }
      // 2. Fallback overlay button clickMatchingElement
      if (expr.includes('got it|not now|dismiss')) {
        return [{ frameId: 'f1', value: null }]
      }
      // 3. Caption readout from readTikTokCaptionText
      if (expr.includes('return { found: true, text: String(el.innerText')) {
        if (overwriteWithHashOnSubmit) {
          captionText = 'a'.repeat(64)
          overwriteWithHashOnSubmit = false
        }
        return [{ frameId: 'f1', value: { found: true, text: captionText } }]
      }
      // 4. Visibility combobox read / option select
      if (expr.includes('button[role="combobox"]')) {
        return [{ frameId: 'f1', value: { found: true, text: currentVis, x: 220, y: 310 } }]
      }
      if (expr.includes('role="radio"')) {
        return [{ frameId: 'f1', value: currentVis === 'Only you' }]
      }
      if (expr.includes('only you') && dropdownOpen) {
        return [{ frameId: 'f1', value: { found: true, text: 'Only you', x: 220, y: 350 } }]
      }
      // 5. Post button locator
      if (expr.includes('post_video_button')) {
        return [{ frameId: 'f1', value: { x: 480, y: 520, text: 'Post' } }]
      }
      // 6. Editor availability check
      if (expr.includes('public-DraftEditor-content') && expr.includes('r.width > 20 && r.height > 10')) {
        return [{ frameId: 'f1', value: true }]
      }
      // 7. fillEditableField hit
      if (expr.includes('findVisible') || (expr.includes('querySelectorAll') && expr.includes('rect.left'))) {
        return [{ frameId: 'f1', value: { found: true, x: 160, y: 240 } }]
      }
      return []
    },
    async clickPoint(x, y) {
      clicks.push({ x, y })
      for (const ov of activeOverlays) {
        if (ov.open && x === ov.dismissX && y === ov.dismissY) {
          ov.open = false
          return
        }
      }
      if (x === 220 && y === 310) dropdownOpen = true
      if (x === 220 && y === 350) {
        currentVis = 'Only you'
        dropdownOpen = false
      }
      if (x === 480 && y === 520) {
        currentUrl = 'https://www.tiktok.com/tiktokstudio/content'
        currentText = 'Manage your posts'
      }
    },
    async clearAndInsertText(_frameId, x, y, val) {
      typed.push({ x, y, val })
      if (!stickyHash) {
        captionText = val
      }
    },
    async captureScreenshot() {
      return Buffer.from('png').toString('base64')
    },
    async dispose() {},
  }

  return {
    cdp,
    driver: {
      openUrl: async () => ({ ok: true }),
      readPage: async () => ({ url: currentUrl, title: 'TikTok Studio', text: currentText }),
      openCdpPage: async () => cdp,
    },
    getClicks: () => clicks,
    getTyped: () => typed,
    getOverlays: () => activeOverlays,
    getCaption: () => captionText,
    media,
  }
}

describe('TikTok Studio Modal Dismissal and Anti-Filename-Overwrite Hardening', () => {
  it('detects SHA-256 and long staged hashes without false positives on normal captions or short stems', () => {
    const sha = 'a'.repeat(64)
    const media = [{ sha256: sha, objectPath: `/tmp/${sha}.mp4` }, { objectPath: '/tmp/v.mp4' }]

    assert.equal(isFilenameHashLike(sha, media), true)
    assert.equal(isFilenameHashLike(`${sha}.mp4`, media), true)
    assert.equal(isFilenameHashLike('b'.repeat(32), []), true)
    assert.equal(isFilenameHashLike(sha.slice(0, 24), media), true)
    assert.equal(isFilenameHashLike('a'.repeat(16), [{ objectPath: `/tmp/${'a'.repeat(16)}.mp4` }]), true)

    // Must not false-positive on short basename like "v" or genuine multi-word caption
    assert.equal(isFilenameHashLike('v', media), false)
    assert.equal(isFilenameHashLike('Say goodbye to endless queues in AI video!', media), false)
  })

  it('dismisses TikTok content-check and editing-feature onboarding overlays safely without clicking Turn on', async () => {
    const harness = makeDomTikTokCdp({
      overlays: [
        { open: true, dismissX: 70, dismissY: 90, dismissLabel: 'Cancel' },
        { open: true, dismissX: 110, dismissY: 130, dismissLabel: 'Got it' },
      ],
    })

    await dismissTikTokOverlays(harness.cdp)
    assert.equal(harness.getOverlays().every((o) => o.open === false), true)
    assert.deepEqual(harness.getClicks(), [
      { x: 70, y: 90 },
      { x: 110, y: 130 },
    ])
  })

  it('recovers when TikTok overwrites caption with SHA-256 hash on upload or pre-submit, and aborts without clicking Post if persistent', async () => {
    const tikTok = createTikTokAdapter()
    const sha = 'a'.repeat(64)

    // 1. Auto-recovers when caption starts as SHA-256 hash and gets overwritten right before Post
    const recoverHarness = makeDomTikTokCdp({
      initialCaption: sha,
      overwriteWithHashOnSubmit: true,
      overlays: [{ open: true, dismissX: 70, dismissY: 90, dismissLabel: 'Cancel' }],
    })
    const inj = await tikTok.injectDraft({
      driver: recoverHarness.driver,
      account: { profileId: 'p_tt' },
      record: {
        id: 'pub_rec',
        caption: 'Seedance 2.5 Studio Demo',
        tags: ['AIvideo'],
        visibility: 'private',
        media: recoverHarness.media,
      },
      cdpSession: recoverHarness.cdp,
    })
    assert.equal(inj.status, 'awaiting_confirm')
    assert.ok(recoverHarness.getCaption().includes('Seedance 2.5 Studio Demo'))

    const sub = await tikTok.submitDraft({
      driver: recoverHarness.driver,
      account: { profileId: 'p_tt' },
      record: {
        id: 'pub_rec',
        caption: 'Seedance 2.5 Studio Demo',
        tags: ['AIvideo'],
        visibility: 'private',
        media: recoverHarness.media,
      },
      cdpSession: recoverHarness.cdp,
    })
    assert.equal(sub.status, 'published')
    assert.ok(recoverHarness.getCaption().includes('Seedance 2.5 Studio Demo'))

    // 2. Persistent SHA-256 overwrite aborts BEFORE Post click with caption_fill_failed
    const stuckHarness = makeDomTikTokCdp({
      initialCaption: sha,
      stickyHash: true,
    })
    const stuckRes = await tikTok.submitDraft({
      driver: stuckHarness.driver,
      account: { profileId: 'p_tt' },
      record: {
        id: 'pub_stuck',
        caption: 'Genuine post description',
        visibility: 'public',
        media: stuckHarness.media,
      },
      cdpSession: stuckHarness.cdp,
    })
    assert.equal(stuckRes.status, 'failed')
    assert.equal(stuckRes.reasonCode, 'caption_fill_failed')
    assert.equal(stuckRes.ambiguousAfterSubmit, false)
    assert.equal(stuckHarness.getClicks().some((c) => c.x === 480 && c.y === 520), false)

    // 3. Human challenge before Post surfaces needs_human_auth without clicking Post
    const challengeHarness = makeDomTikTokCdp({
      initialCaption: 'Valid caption text',
      challengeBeforePost: true,
    })
    const chalRes = await tikTok.submitDraft({
      driver: challengeHarness.driver,
      account: { profileId: 'p_tt' },
      record: {
        id: 'pub_chal',
        caption: 'Valid caption text',
        visibility: 'public',
        media: challengeHarness.media,
      },
      cdpSession: challengeHarness.cdp,
    })
    assert.equal(chalRes.status, 'needs_human_auth')
    assert.equal(challengeHarness.getClicks().some((c) => c.x === 480 && c.y === 520), false)

    // ensureTikTokCaption standalone check returns failure if still mismatched
    const standalone = await ensureTikTokCaption(stuckHarness.cdp, 'Must appear', stuckHarness.media)
    assert.equal(standalone.ok, false)
  })
})
