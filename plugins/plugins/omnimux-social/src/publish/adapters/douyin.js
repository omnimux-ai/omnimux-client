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

const DOUYIN_VISIBILITY_RE = {
  public: /^(公开|所有人可见)/i,
  friends: /^(好友可见|互关朋友可见)/i,
  private: /^(仅自己可见|私密)/i,
  unlisted: /^(仅自己可见|私密)/i,
}

async function selectDouyinVisibility(cdp, visibility) {
  const targetRe = DOUYIN_VISIBILITY_RE[visibility] || DOUYIN_VISIBILITY_RE.private
  const hit = await clickMatchingElement(cdp, {
    selectors: ['label', '[role="radio"]', 'span', 'div'],
    patternSource: targetRe.source,
    patternFlags: targetRe.flags || 'i',
  })
  await sleep(250)
  const verified = await cdp.evalAllFrames(`(() => {
    const re = new RegExp(${JSON.stringify(targetRe.source)}, 'i');
    for (const label of document.querySelectorAll('label, [role="radio"]')) {
      const txt = String(label.innerText || label.textContent || '').trim();
      if (!re.test(txt)) continue;
      const input = label.querySelector('input[type="radio"]');
      if ((input && input.checked) || label.getAttribute('aria-checked') === 'true' || /checked|active|selected/i.test(String(label.className || ''))) {
        return true;
      }
    }
    return false;
  })()`)
  return Boolean(hit && verified.some((r) => r?.value === true))
}

export function createDouyinAdapter() {
  return createPlatformPublishAdapter({
    platform: 'douyin',
    displayName: '抖音创作者平台',
    studioUrl: PLATFORM_STUDIO_URLS.douyin,
    urlHint: 'creator.douyin.com',
    supportedModes: ['video', 'image'],
    supportsPlatformDraft: true,

    async injectCdp({ cdp, record }) {
      await dismissOptionalModals(cdp)
      if (record.mode === 'image') {
        await clickMatchingElement(cdp, {
          selectors: ['[role="tab"]', 'div', 'span', 'button'],
          patternSource: '^发布图文$',
        })
        await sleep(400)
      }

      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 25_000 })
      if (!upload.uploaded && Array.isArray(record.media) && record.media.length > 0) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'Douyin file input missing' }
      }

      const ready = await waitUntil(async () => {
        const res = await cdp.evalAllFrames(`Boolean(document.querySelector('input[placeholder*="作品标题"], .zone-container, [contenteditable="true"]'))`)
        return res.some((r) => r?.value === true)
      }, { timeoutMs: 35_000, intervalMs: 600 })
      if (!ready) {
        return { status: 'failed', reasonCode: 'studio_not_ready', message: 'Douyin upload metadata form did not render.' }
      }

      if (record.title) {
        await fillEditableField(cdp, ['input[placeholder*="作品标题"]', 'input[placeholder*="填写标题"]'], record.title.slice(0, 30))
      }
      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['.zone-container', '[contenteditable="true"][data-placeholder]', '[contenteditable="true"]'], text)
      }

      if (record.mode === 'video' && record.coverMode === 'custom' && record.cover?.objectPath) {
        await uploadStagedCover(cdp, record.cover, {
          triggerPattern: '^(设置封面|选择封面|修改封面|上传封面)$',
        })
      }

      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        const ok = await selectDouyinVisibility(cdp, visibility)
        if (!ok) {
          return { status: 'failed', reasonCode: 'visibility_guard_failed', message: `Could not confirm Douyin visibility "${visibility}".` }
        }
      }
      return { message: 'Douyin creator form uploaded and configured cleanly.' }
    },

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        const ok = await selectDouyinVisibility(cdp, visibility)
        if (!ok) {
          return { ok: false, status: 'failed', reasonCode: 'visibility_guard_failed', message: `Refusing Douyin publish: visibility "${visibility}" not confirmed.` }
        }
      }

      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['button', '[role="button"]'],
        patternSource: '^(发布|立即发布)$',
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
          message: waitRes.message || 'Douyin Publish button unavailable or still uploading.',
        }
      }
      const btn = waitRes.button
      tracker.clickDispatched = true
      await cdp.clickPoint(btn.x, btn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (String(snap.url || '').includes('/content/manage') || /(发布成功|作品已发布)/.test(snap.text || '')) {
          return { published: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.douyin }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'Douyin work published and confirmed.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'Douyin publish click dispatched without manage-page confirmation.' }
    },

    async saveDraftCdp({ cdp, tracker, signal, uploadTimeoutMs, onProgress }) {
      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['button', '[role="button"]', 'div', 'span'],
        patternSource: '^(存草稿|保存草稿|暂存离开)$',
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
          message: waitRes.message || 'Douyin Save draft button unavailable.',
        }
      }
      const draftBtn = await findPlatformDraftButton(cdp, {
        selectors: ['button', '[role="button"]', 'div', 'span'],
        patternSource: '^(存草稿|保存草稿|暂存离开)$',
      })
      const targetBtn = draftBtn || waitRes.button
      if (!targetBtn) {
        return { ok: false, status: 'failed', reasonCode: 'draft_button_unavailable', message: 'Douyin Save draft button missing.' }
      }
      tracker.clickDispatched = true
      await cdp.clickPoint(targetBtn.x, targetBtn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (String(snap.url || '').includes('/content/manage') || /(已存草稿|保存草稿成功|草稿箱)/.test(snap.text || '')) {
          return { saved: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.douyin }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.saved) {
        return { ok: true, status: 'saved_to_platform_draft', publishedUrl: confirmed.publishedUrl, message: 'Saved to Douyin creator drafts.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'draft_save_ambiguous', message: 'Douyin Save draft clicked without confirmation.' }
    },
  })
}
