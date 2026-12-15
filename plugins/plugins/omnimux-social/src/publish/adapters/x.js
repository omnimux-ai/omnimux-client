import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  createPlatformPublishAdapter,
  detectHumanAuthChallenge,
  fillEditableField,
  readCdpPageSnapshot,
  uploadStagedMedia,
  waitUntil,
} from './common.js'
import { waitForUploadAndSubmitReady } from './upload-wait.js'

export function createXAdapter() {
  return createPlatformPublishAdapter({
    platform: 'x',
    displayName: 'X Composer',
    studioUrl: PLATFORM_STUDIO_URLS.x,
    urlHint: 'x.com',
    supportedModes: ['text', 'image', 'video'],

    async injectCdp({ cdp, record }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        return {
          status: 'failed',
          reasonCode: 'visibility_unsupported',
          message: `X Composer only supports public posts (requested "${visibility}").`,
        }
      }

      const ready = await waitUntil(async () => {
        const res = await cdp.evalAllFrames(`Boolean(document.querySelector('[data-testid="tweetTextarea_0"]'))`)
        return res.some((r) => r?.value === true)
      }, { timeoutMs: 20_000, intervalMs: 400 })
      if (!ready) {
        return { status: 'failed', reasonCode: 'composer_not_ready', message: 'X composer editor did not load.' }
      }

      if (Array.isArray(record.media) && record.media.length > 0) {
        const up = await uploadStagedMedia(cdp, record.media, { timeoutMs: 15_000 })
        if (!up.uploaded) {
          return { status: 'failed', reasonCode: 'upload_input_missing', message: up.error || 'X media input missing' }
        }
        await waitUntil(async () => {
          const res = await cdp.evalAllFrames(`Boolean(document.querySelector('[data-testid="attachments"]'))`)
          return res.some((r) => r?.value === true)
        }, { timeoutMs: 25_000, intervalMs: 500 })
      }

      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['[data-testid="tweetTextarea_0"]'], text)
      }
      return { message: 'X post composed cleanly in isolated browser tab.' }
    },

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'visibility_unsupported',
          message: `Refusing submit: X only supports public posts (requested "${visibility}").`,
        }
      }

      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['[data-testid="tweetButton"]', '[data-testid="tweetButtonInline"]'],
        patternSource: '',
        maxTotalMs: uploadTimeoutMs,
        signal,
        onProgress,
      })

      if (!waitRes.ok) {
        return {
          ok: false,
          status: waitRes.status || 'failed',
          reasonCode: waitRes.reasonCode === 'submit_button_missing' ? 'post_button_unavailable' : waitRes.reasonCode,
          message: waitRes.message || 'X Post button unavailable or disabled.',
        }
      }
      const btn = waitRes.button

      tracker.clickDispatched = true
      await cdp.clickPoint(btn.x, btn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (detectHumanAuthChallenge(snap).detected) return { challenge: true }
        if (!String(snap.url || '').includes('/compose/post') || /your post was sent|已发送你的帖子/i.test(snap.text || '')) {
          return { published: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.x }
        }
        return null
      }, { timeoutMs: 20_000, intervalMs: 500 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'X post published and confirmed.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'X Post click dispatched without confirmation.' }
    },
  })
}
