import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  clickMatchingElement,
  createPlatformPublishAdapter,
  dismissOptionalModals,
  fillEditableField,
  findPlatformDraftButton,
  PUBLISH_BUTTON_EXCLUDE_SOURCE,
  readCdpPageSnapshot,
  sleep,
  uploadStagedCover,
  uploadStagedMedia,
  waitUntil,
} from './common.js'
import { waitForUploadAndSubmitReady } from './upload-wait.js'

const BILI_DYNAMIC_URL = 'https://t.bilibili.com/'

async function selectBilibiliVisibility(cdp, visibility) {
  if (visibility === 'public') return { ok: true }
  if (visibility !== 'private') {
    return {
      ok: false,
      unsupported: true,
      message: `Bilibili video studio does not support "${visibility}" visibility (only "public" or "private").`,
    }
  }
  const hit = await clickMatchingElement(cdp, {
    selectors: ['label', '.check-radio-v2-container', '[role="radio"]', 'span'],
    patternSource: '^(仅自己可见|仅自己|私密)$',
  })
  await sleep(250)
  const verified = await cdp.evalAllFrames(`(() => {
    for (const el of document.querySelectorAll('label, .check-radio-v2-container, [role="radio"]')) {
      const txt = String(el.innerText || el.textContent || '').trim();
      if (!/(仅自己可见|仅自己|私密)/.test(txt)) continue;
      const input = el.querySelector('input[type="radio"], input[type="checkbox"]');
      if ((input && input.checked) || /active|checked|selected/i.test(String(el.className || ''))) return true;
    }
    return false;
  })()`)
  return { ok: Boolean(hit && verified.some((r) => r?.value === true)), unsupported: false }
}

export function createBilibiliAdapter() {
  return createPlatformPublishAdapter({
    platform: 'bilibili',
    displayName: '哔哩哔哩创作中心',
    studioUrl: PLATFORM_STUDIO_URLS.bilibili,
    urlHint: 'bilibili.com',
    supportedModes: ['video', 'image', 'text'],
    supportsPlatformDraft: true,

    async injectCdp({ cdp, driver, account, profile, record }) {
      const profileId = profile?.id || account?.profileId
      const visibility = record.visibility || 'public'
      if (record.mode !== 'video') {
        if (visibility !== 'public') {
          return {
            status: 'failed',
            reasonCode: 'visibility_unsupported',
            message: `Bilibili dynamic composer only supports public posts (requested "${visibility}").`,
          }
        }
        await driver.openUrl?.({
          profileId,
          url: BILI_DYNAMIC_URL,
          background: record?.headless !== false,
          cdp: true,
          reuseIfRunning: true,
        })
        await sleep(800)
        if (Array.isArray(record.media) && record.media.length > 0) {
          await uploadStagedMedia(cdp, record.media, { timeoutMs: 15_000 })
        }
        const text = buildPublishText(record)
        if (text) {
          await fillEditableField(cdp, ['.bili-rich-textarea__inner', '[contenteditable="true"]', 'textarea'], text)
        }
        return { message: 'Bilibili dynamic composer staged cleanly.' }
      }

      if (visibility === 'friends' || visibility === 'unlisted') {
        return {
          status: 'failed',
          reasonCode: 'visibility_unsupported',
          message: `Bilibili video studio only supports "public" or "private" visibility (requested "${visibility}").`,
        }
      }

      await dismissOptionalModals(cdp)
      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 25_000 })
      if (!upload.uploaded && Array.isArray(record.media) && record.media.length > 0) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'Bilibili video upload input missing' }
      }

      const ready = await waitUntil(async () => {
        const res = await cdp.evalAllFrames(`Boolean(document.querySelector('input[placeholder*="请输入稿件标题"], input[placeholder*="标题"]'))`)
        return res.some((r) => r?.value === true)
      }, { timeoutMs: 35_000, intervalMs: 600 })
      if (!ready) {
        return { status: 'failed', reasonCode: 'studio_not_ready', message: 'Bilibili video upload metadata form did not render.' }
      }

      if (record.title) {
        await fillEditableField(cdp, ['input[placeholder*="请输入稿件标题"]', 'input[placeholder*="标题"]'], record.title.slice(0, 80))
      }
      const desc = buildPublishText(record)
      if (desc) {
        await fillEditableField(cdp, ['.ql-editor', '[contenteditable="true"]', 'textarea'], desc)
      }

      if (record.mode === 'video' && record.coverMode === 'custom' && record.cover?.objectPath) {
        await uploadStagedCover(cdp, record.cover, {
          triggerPattern: '^(更换封面|上传封面|设置封面)$',
        })
      }

      if (visibility !== 'public') {
        const visRes = await selectBilibiliVisibility(cdp, visibility)
        if (!visRes.ok) {
          return {
            status: 'failed',
            reasonCode: visRes.unsupported ? 'visibility_unsupported' : 'visibility_guard_failed',
            message: visRes.message || `Could not confirm Bilibili visibility "${visibility}".`,
          }
        }
      }
      return { message: 'Bilibili video uploaded and form filled cleanly.' }
    },

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      const visibility = record.visibility || 'public'
      if (record.mode !== 'video') {
        if (visibility !== 'public') {
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'visibility_unsupported',
            message: `Refusing submit: Bilibili dynamic composer only supports public posts (requested "${visibility}").`,
          }
        }
      } else if (visibility !== 'public') {
        const visRes = await selectBilibiliVisibility(cdp, visibility)
        if (!visRes.ok) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: visRes.unsupported ? 'visibility_unsupported' : 'visibility_guard_failed',
            message: visRes.message || `Refusing Bilibili video submit without confirmed visibility "${visibility}".`,
          }
        }
      }

      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['button', '.submit-add', '[role="button"]'],
        patternSource: '^(立即投稿|发布|发送)$',
        maxTotalMs: uploadTimeoutMs,
        signal,
        dismissOverlays: dismissOptionalModals,
        onProgress,
      })
      if (!waitRes.ok) {
        return {
          ok: false,
          status: waitRes.status || 'failed',
          reasonCode: waitRes.reasonCode === 'submit_button_missing' ? 'publish_button_unavailable' : waitRes.reasonCode,
          message: waitRes.message || 'Bilibili submit button unavailable.',
        }
      }
      const btn = waitRes.button
      tracker.clickDispatched = true
      await cdp.clickPoint(btn.x, btn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (/(稿件投递成功|投稿成功|发布成功)/.test(snap.text || '') || String(snap.url || '').includes('upload-manager')) {
          return { published: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.bilibili }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'Bilibili submission confirmed.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'Bilibili submit dispatched without confirmation banner.' }
    },

    async saveDraftCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      if (record.mode && record.mode !== 'video') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'platform_draft_unsupported',
          message: 'Bilibili dynamic posts do not have a creator draft box; only video submissions support drafts.',
        }
      }
      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['button', '.submit-draft', '[role="button"]'],
        patternSource: '^(存草稿|保存草稿)$',
        excludeSource: PUBLISH_BUTTON_EXCLUDE_SOURCE,
        maxTotalMs: uploadTimeoutMs,
        signal,
        dismissOverlays: dismissOptionalModals,
        onProgress,
      })
      if (!waitRes.ok) {
        return {
          ok: false,
          status: waitRes.status || 'failed',
          reasonCode: waitRes.reasonCode === 'submit_button_missing' ? 'draft_button_unavailable' : waitRes.reasonCode,
          message: waitRes.message || 'Bilibili Save draft button unavailable.',
        }
      }
      const draftBtn = await findPlatformDraftButton(cdp, {
        selectors: ['button', '.submit-draft', '[role="button"]'],
        patternSource: '^(存草稿|保存草稿)$',
      })
      const targetBtn = draftBtn || waitRes.button
      if (!targetBtn) {
        return { ok: false, status: 'failed', reasonCode: 'draft_button_unavailable', message: 'Bilibili Save draft button missing.' }
      }
      tracker.clickDispatched = true
      await cdp.clickPoint(targetBtn.x, targetBtn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (/(已保存至草稿|草稿保存成功|存草稿成功)/.test(snap.text || '') || String(snap.url || '').includes('upload-manager')) {
          return { saved: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.bilibili }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.saved) {
        return { ok: true, status: 'saved_to_platform_draft', publishedUrl: confirmed.publishedUrl, message: 'Saved to Bilibili video drafts.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'draft_save_ambiguous', message: 'Bilibili Save draft clicked without confirmation.' }
    },
  })
}
