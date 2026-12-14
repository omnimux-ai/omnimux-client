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

const KS_VISIBILITY_RE = {
  public: /^(公开|所有人可见)/i,
  friends: /^(好友可见|互关好友可见)/i,
  private: /^(仅自己可见|私密)/i,
  unlisted: /^(仅自己可见|私密)/i,
}

async function selectKsVisibility(cdp, visibility) {
  const targetRe = KS_VISIBILITY_RE[visibility] || KS_VISIBILITY_RE.private
  const hit = await clickMatchingElement(cdp, {
    selectors: ['label', '.ant-radio-wrapper', '[role="radio"]', 'span'],
    patternSource: targetRe.source,
    patternFlags: targetRe.flags || 'i',
  })
  await sleep(250)
  const verified = await cdp.evalAllFrames(`(() => {
    const re = new RegExp(${JSON.stringify(targetRe.source)}, 'i');
    for (const el of document.querySelectorAll('label, .ant-radio-wrapper, [role="radio"]')) {
      const txt = String(el.innerText || el.textContent || '').trim();
      if (!re.test(txt)) continue;
      const input = el.querySelector('input[type="radio"]');
      if ((input && input.checked) || /checked|active|selected/i.test(String(el.className || ''))) {
        return true;
      }
    }
    return false;
  })()`)
  return Boolean(hit && verified.some((r) => r?.value === true))
}

export function createKuaishouAdapter() {
  return createPlatformPublishAdapter({
    platform: 'kuaishou',
    displayName: '快手创作者平台',
    studioUrl: PLATFORM_STUDIO_URLS.kuaishou,
    urlHint: 'cp.kuaishou.com',
    supportedModes: ['video', 'image'],
    supportsPlatformDraft: true,

    async injectCdp({ cdp, record }) {
      await dismissOptionalModals(cdp)
      if (record.mode === 'image') {
        await clickMatchingElement(cdp, {
          selectors: ['button', '[role="tab"]', 'a', 'div'],
          patternSource: '^上传图文$',
        })
        await sleep(400)
      }

      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 25_000 })
      if (!upload.uploaded && Array.isArray(record.media) && record.media.length > 0) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'Kuaishou file input missing' }
      }

      const ready = await waitUntil(async () => {
        const res = await cdp.evalAllFrames(`Boolean(document.querySelector('[contenteditable="true"], textarea, input[placeholder*="作品描述"]'))`)
        return res.some((r) => r?.value === true)
      }, { timeoutMs: 35_000, intervalMs: 600 })
      if (!ready) {
        return { status: 'failed', reasonCode: 'studio_not_ready', message: 'Kuaishou upload editor did not appear.' }
      }

      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['[contenteditable="true"][placeholder]', '[contenteditable="true"]', 'textarea'], text)
      }

      if (record.mode === 'video' && record.coverMode === 'custom' && record.cover?.objectPath) {
        await uploadStagedCover(cdp, record.cover, {
          triggerPattern: '^(设置封面|选择封面|修改封面|上传封面)$',
        })
      }

      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        const ok = await selectKsVisibility(cdp, visibility)
        if (!ok) {
          return { status: 'failed', reasonCode: 'visibility_guard_failed', message: `Could not confirm Kuaishou visibility "${visibility}".` }
        }
      }
      return { message: 'Kuaishou upload media and caption ready.' }
    },

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        const ok = await selectKsVisibility(cdp, visibility)
        if (!ok) {
          return { ok: false, status: 'failed', reasonCode: 'visibility_guard_failed', message: `Refusing Kuaishou submit: visibility "${visibility}" not confirmed.` }
        }
      }

      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['button', '[role="button"]'],
        patternSource: '^(发布|确认发布)$',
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
          message: waitRes.message || 'Kuaishou Publish button unavailable.',
        }
      }
      const btn = waitRes.button
      tracker.clickDispatched = true
      await cdp.clickPoint(btn.x, btn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (String(snap.url || '').includes('/article/manage') || /(发布成功|作品已发布)/.test(snap.text || '')) {
          return { published: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.kuaishou }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'Kuaishou work published cleanly.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'Kuaishou publish click dispatched without manage redirect.' }
    },

    async saveDraftCdp({ cdp, tracker, signal, uploadTimeoutMs, onProgress }) {
      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['button', '[role="button"]', 'span'],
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
          message: waitRes.message || 'Kuaishou Save draft button unavailable.',
        }
      }
      const draftBtn = await findPlatformDraftButton(cdp, {
        selectors: ['button', '[role="button"]', 'span'],
        patternSource: '^(存草稿|保存草稿)$',
      })
      const targetBtn = draftBtn || waitRes.button
      if (!targetBtn) {
        return { ok: false, status: 'failed', reasonCode: 'draft_button_unavailable', message: 'Kuaishou Save draft button missing.' }
      }
      tracker.clickDispatched = true
      await cdp.clickPoint(targetBtn.x, targetBtn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (String(snap.url || '').includes('/article/manage') || /(已存草稿|保存草稿成功|草稿箱)/.test(snap.text || '')) {
          return { saved: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.kuaishou }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.saved) {
        return { ok: true, status: 'saved_to_platform_draft', publishedUrl: confirmed.publishedUrl, message: 'Saved to Kuaishou creator drafts.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'draft_save_ambiguous', message: 'Kuaishou Save draft clicked without confirmation.' }
    },
  })
}
