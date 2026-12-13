import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  clickMatchingElement,
  createPlatformPublishAdapter,
  dismissOptionalModals,
  fillEditableField,
  readCdpPageSnapshot,
  sleep,
  uploadStagedMedia,
  waitUntil,
} from './common.js'
import { waitForUploadAndSubmitReady } from './upload-wait.js'

export function createInstagramAdapter() {
  return createPlatformPublishAdapter({
    platform: 'instagram',
    displayName: 'Instagram Web',
    studioUrl: PLATFORM_STUDIO_URLS.instagram,
    urlHint: 'instagram.com',
    supportedModes: ['image', 'video'],

    async injectCdp({ cdp, record }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        return {
          status: 'failed',
          reasonCode: 'visibility_unsupported',
          message: `Instagram Web composer only supports public feed posts (requested "${visibility}").`,
        }
      }
      await dismissOptionalModals(cdp)
      await clickMatchingElement(cdp, {
        selectors: ['a[href="#"]', 'button', '[role="button"]', 'svg[aria-label="New post"]'],
        patternSource: '^(create|new post|新建|创建)$',
      })
      await sleep(500)

      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 20_000 })
      if (!upload.uploaded) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'Instagram file input missing' }
      }

      // Advance crop and filter screens
      for (let step = 0; step < 2; step += 1) {
        await sleep(800)
        await clickMatchingElement(cdp, {
          selectors: ['[role="dialog"] button', '[role="dialog"] [role="button"]'],
          patternSource: '^(next|下一步)$',
          requireEnabled: true,
        })
      }
      await sleep(600)

      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['[role="dialog"] [aria-label*="Write a caption"]', '[role="dialog"] [role="textbox"]'], text)
      }
      return { message: 'Instagram post media staged and caption filled.' }
    },

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        return { ok: false, status: 'failed', reasonCode: 'visibility_unsupported', message: `Instagram Web only supports public visibility (requested "${visibility}").` }
      }
      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['[role="dialog"] button', '[role="dialog"] [role="button"]'],
        patternSource: '^(share|分享|发布)$',
        maxTotalMs: uploadTimeoutMs,
        signal,
        dismissOverlays: dismissOptionalModals,
        onProgress,
      })
      if (!waitRes.ok) {
        return {
          ok: false,
          status: waitRes.status || 'failed',
          reasonCode: waitRes.reasonCode === 'submit_button_missing' ? 'share_button_unavailable' : waitRes.reasonCode,
          message: waitRes.message || 'Instagram Share button not found or disabled.',
        }
      }
      const shareBtn = waitRes.button
      tracker.clickDispatched = true
      await cdp.clickPoint(shareBtn.x, shareBtn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (/(your post has been shared|your reel has been shared|帖子已分享)/i.test(snap.text || '')) {
          return { published: true, publishedUrl: PLATFORM_MANAGE_URLS.instagram }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'Instagram post shared and confirmed.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'Instagram Share triggered without confirmation banner.' }
    },
  })
}
