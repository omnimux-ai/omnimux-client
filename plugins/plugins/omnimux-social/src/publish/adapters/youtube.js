import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  clickMatchingElement,
  createPlatformPublishAdapter,
  dismissOptionalModals,
  fillEditableField,
  readCdpPageSnapshot,
  sleep,
  uploadStagedCover,
  uploadStagedMedia,
  waitUntil,
} from './common.js'
import { normalizeSingleLineTitle, truncateUtf16Safe } from './text-utils.js'
import { waitForUploadAndSubmitReady } from './upload-wait.js'

const YT_VISIBILITY_RADIO = {
  public: 'PUBLIC',
  unlisted: 'UNLISTED',
  private: 'PRIVATE',
  friends: 'UNLISTED',
}

async function selectYtVisibility(cdp, targetRadioName) {
  const clicked = await cdp.evalAllFrames(`(() => {
    const radio = document.querySelector('tp-yt-paper-radio-button[name="${targetRadioName}"]');
    if (!radio) return null;
    radio.scrollIntoView({ block: 'center', inline: 'center' });
    const r = radio.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`)
  const pos = clicked.find((r) => r?.value)?.value
  if (!pos) return false
  await cdp.clickPoint(pos.x, pos.y)
  await sleep(300)
  const verified = await cdp.evalAllFrames(`(() => {
    const radio = document.querySelector('tp-yt-paper-radio-button[name="${targetRadioName}"]');
    return Boolean(radio && (radio.checked || radio.getAttribute('aria-checked') === 'true'));
  })()`)
  return verified.some((r) => r?.value === true)
}

export function createYouTubeAdapter() {
  return createPlatformPublishAdapter({
    platform: 'youtube',
    displayName: 'YouTube Studio',
    studioUrl: PLATFORM_STUDIO_URLS.youtube,
    urlHint: 'studio.youtube.com',
    supportedModes: ['video'],

    async injectCdp({ cdp, record }) {
      await dismissOptionalModals(cdp)
      if (!Array.isArray(record.media) || !record.media.some((m) => m?.kind === 'video')) {
        return { status: 'failed', reasonCode: 'video-required', message: 'YouTube Studio adapter requires a video asset.' }
      }

      // Open upload dialog from Studio header Create -> Upload videos if file input not already open
      const existingInput = await cdp.findFileInput({ preferVideo: true }).catch(() => null)
      if (!existingInput) {
        await clickMatchingElement(cdp, {
          selectors: ['#create-icon', 'ytcp-button#create-icon', 'button'],
          patternSource: '^(create|创建)$',
        })
        await sleep(350)
        await clickMatchingElement(cdp, {
          selectors: ['tp-yt-paper-item', '[role="menuitem"]', 'button'],
          patternSource: '(upload video|上传视频)',
        })
      }

      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 25_000 })
      if (!upload.uploaded) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'YouTube upload input missing' }
      }

      const detailsReady = await waitUntil(async () => {
        const res = await cdp.evalAllFrames(`Boolean(document.querySelector('ytcp-video-title #textbox, #title-textarea #textbox'))`)
        return res.some((r) => r?.value === true)
      }, { timeoutMs: 35_000, intervalMs: 500 })
      if (!detailsReady) {
        return { status: 'failed', reasonCode: 'dialog_not_ready', message: 'YouTube upload details dialog did not open.' }
      }

      if (record.title) {
        await fillEditableField(cdp, ['ytcp-video-title #textbox', '#title-textarea #textbox'], normalizeSingleLineTitle(record.title, 100))
      }
      const descText = buildPublishText(record)
      if (descText) {
        await fillEditableField(cdp, ['ytcp-video-description #textbox', '#description-textarea #textbox'], truncateUtf16Safe(descText, 5000))
      }

      if (record.mode === 'video' && record.coverMode === 'custom' && record.cover?.objectPath) {
        await uploadStagedCover(cdp, record.cover, {
          triggerSelectors: ['button', '[role="button"]', 'ytcp-thumbnail-uploader'],
          triggerPattern: '^(upload thumbnail|upload file|上传缩略图|上传图片)$',
          confirmPattern: '',
        })
      }

      // Mark not made for kids if present
      const kidsPos = (await cdp.evalAllFrames(`(() => {
        const el = document.querySelector('tp-yt-paper-radio-button[name="VIDEO_MADE_FOR_KIDS_NOT_MFK"]');
        if (!el) return null;
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`)).find((r) => r?.value)?.value
      if (kidsPos) await cdp.clickPoint(kidsPos.x, kidsPos.y)

      // Advance steps to Visibility panel
      for (let i = 0; i < 3; i += 1) {
        await sleep(350)
        await clickMatchingElement(cdp, { selectors: ['#next-button', 'ytcp-button#next-button'], requireEnabled: true })
      }
      await sleep(400)

      const visibility = record.visibility || 'private'
      const radioName = YT_VISIBILITY_RADIO[visibility] || 'PRIVATE'
      const visOk = await selectYtVisibility(cdp, radioName)
      if (visibility !== 'public' && !visOk) {
        return { status: 'failed', reasonCode: 'visibility_guard_failed', message: `Could not confirm YouTube visibility radio "${radioName}".` }
      }

      return { visibilitySet: radioName, message: 'YouTube Studio video uploaded and configured; ready for single-click Publish.' }
    },

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      const visibility = record.visibility || 'private'
      const radioName = YT_VISIBILITY_RADIO[visibility] || 'PRIVATE'
      if (visibility !== 'public') {
        const ok = await selectYtVisibility(cdp, radioName)
        if (!ok) {
          return { ok: false, status: 'failed', reasonCode: 'visibility_guard_failed', message: `YouTube visibility radio "${radioName}" not confirmed checked.` }
        }
      }

      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['#done-button', 'ytcp-button#done-button'],
        patternSource: '',
        maxTotalMs: uploadTimeoutMs,
        signal,
        dismissOverlays: dismissOptionalModals,
        onProgress,
      })

      if (!waitRes.ok) {
        return {
          ok: false,
          status: waitRes.status || 'failed',
          reasonCode: waitRes.reasonCode === 'submit_button_missing' ? 'done_button_unavailable' : waitRes.reasonCode,
          message: waitRes.message || 'YouTube Publish/Save button unavailable.',
        }
      }
      const doneBtn = waitRes.button

      tracker.clickDispatched = true
      await cdp.clickPoint(doneBtn.x, doneBtn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (/(video published|video uploaded|processing|视频已发布|视频已上传)/i.test(snap.text || '')) {
          return { published: true, publishedUrl: PLATFORM_MANAGE_URLS.youtube }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'YouTube Studio video saved/published.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'YouTube Done click dispatched without upload confirmation dialog.' }
    },
  })
}
