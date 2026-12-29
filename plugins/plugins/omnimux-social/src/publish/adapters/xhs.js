import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  clickMatchingElement,
  createPlatformPublishAdapter,
  dismissOptionalModals,
  dismissXhsGuidePopovers,
  fillEditableFieldVerified,
  findPlatformDraftButton,
  PUBLISH_BUTTON_EXCLUDE_SOURCE,
  readCdpPageSnapshot,
  sleep,
  uploadStagedCover,
  uploadStagedMedia,
  waitUntil,
} from './common.js'
import { normalizeSingleLineTitle, truncateUtf16Safe } from './text-utils.js'
import { waitForUploadAndSubmitReady } from './upload-wait.js'

const XHS_DRAFT_SUCCESS_RE = /(暂存成功|已保存|已暂存|草稿保存成功|草稿已保存|已存草稿|已保存到草稿箱|已保存至草稿箱|保存至草稿箱|已存入草稿箱|保存草稿成功|笔记已暂存|已为你暂存|草稿箱)/
const XHS_DRAFT_MODAL_CONFIRM_SOURCE = '^(暂存离开|暂存并离开|保存并离开|保存草稿|存草稿|确定|确认)$'
const XHS_DRAFT_MODAL_FORBID_SOURCE = '(发布|不保存|放弃|丢弃|取消|删除)'

async function confirmXhsDraftLeaveModal(cdp) {
  const modalProbe = await cdp.evalAllFrames(`(() => {
    const forbidRe = new RegExp(${JSON.stringify(XHS_DRAFT_MODAL_FORBID_SOURCE)});
    const confirmRe = new RegExp(${JSON.stringify(XHS_DRAFT_MODAL_CONFIRM_SOURCE)});
    for (const modal of document.querySelectorAll('.d-modal, .reds-modal, [role="dialog"]')) {
      const mr = modal.getBoundingClientRect();
      if (mr.width <= 1 || mr.height <= 1) continue;
      const mText = String(modal.innerText || modal.textContent || '');
      if (!/(暂存|草稿|离开)/.test(mText)) continue;
      if (/(验证码|安全验证|滑块|人机)/.test(mText)) continue;
      for (const btn of modal.querySelectorAll('button, [role="button"]')) {
        const br = btn.getBoundingClientRect();
        if (br.width <= 1 || br.height <= 1 || btn.disabled) continue;
        const label = String(btn.innerText || btn.textContent || '').replace(/\\s+/g, '');
        if (!label || forbidRe.test(label)) continue;
        if (confirmRe.test(label)) {
          btn.scrollIntoView({ block: 'center', inline: 'center' });
          const r = btn.getBoundingClientRect();
          return {
            found: true,
            label,
            tag: btn.tagName,
            rect: { left: r.left, top: r.top, width: r.width, height: r.height },
            x: r.left + r.width / 2,
            y: r.top + r.height / 2,
          };
        }
      }
    }
    return null;
  })()`).catch(() => [])
  const hit = modalProbe.find((r) => r?.value?.found)?.value
  if (!hit) return false
  if (hit.rect && typeof cdp.clickBox === 'function') {
    await cdp.clickBox(hit.rect, { mode: 'human', tag: hit.tag })
  } else {
    await cdp.clickPoint(hit.x, hit.y)
  }
  return true
}

async function isXhsEditorDismissedToUpload(cdp) {
  const res = await cdp.evalAllFrames(`(() => {
    const href = String(location.href || '').toLowerCase();
    if (!href.includes('creator.xiaohongshu.com')) return false;
    if (/(login|passport|verify|captcha|error)/.test(href)) return false;
    const isVis = (sel) => {
      const el = document.querySelector(sel);
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.width > 1 && r.height > 1;
    };
    if (isVis('input[placeholder*="填写标题"]') || isVis('#post-textarea') || isVis('.ql-editor')) return false;
    return Boolean(document.querySelector('input[type="file"]'));
  })()`).catch(() => [])
  return res.some((r) => r?.value === true)
}

const XHS_VISIBILITY_RE = {
  public: /^(公开可见|公开)/i,
  friends: /^(仅互关好友可见|好友可见)/i,
  private: /^(仅自己可见|私密)/i,
  unlisted: /^(仅自己可见|私密)/i,
}

async function selectXhsVisibility(cdp, visibility) {
  const targetRe = XHS_VISIBILITY_RE[visibility] || XHS_VISIBILITY_RE.private
  const hit = await clickMatchingElement(cdp, {
    selectors: ['label', '.el-radio', '[role="radio"]', 'span', 'button'],
    patternSource: targetRe.source,
    patternFlags: targetRe.flags || 'i',
  })
  await sleep(250)
  const verified = await cdp.evalAllFrames(`(() => {
    const re = new RegExp(${JSON.stringify(targetRe.source)}, 'i');
    for (const el of document.querySelectorAll('label, .el-radio, [role="radio"]')) {
      const txt = String(el.innerText || el.textContent || '').trim();
      if (!re.test(txt)) continue;
      const input = el.querySelector('input[type="radio"]');
      if ((input && input.checked) || /is-checked|checked|active|selected/i.test(String(el.className || ''))) {
        return true;
      }
    }
    return false;
  })()`)
  return Boolean(hit && verified.some((r) => r?.value === true))
}

export function createXhsAdapter() {
  return createPlatformPublishAdapter({
    platform: 'xhs',
    displayName: '小红书创作平台',
    studioUrl: PLATFORM_STUDIO_URLS.xhs,
    urlHint: 'creator.xiaohongshu.com',
    supportedModes: ['image', 'video'],
    supportsPlatformDraft: true,

    async injectCdp({ cdp, record }) {
      await dismissOptionalModals(cdp)
      const tabRe = record.mode === 'image' ? '^(上传图文)$' : '^(上传视频)$'
      await clickMatchingElement(cdp, {
        selectors: ['.creator-tab', '[role="tab"]', 'span', 'div'],
        patternSource: tabRe,
      })
      await sleep(400)

      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 25_000 })
      if (!upload.uploaded && Array.isArray(record.media) && record.media.length > 0) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'Xiaohongshu file input missing' }
      }

      const ready = await waitUntil(async () => {
        const res = await cdp.evalAllFrames(`Boolean(document.querySelector('input[placeholder*="填写标题"], #post-textarea, .ql-editor, [contenteditable="true"]'))`)
        return res.some((r) => r?.value === true)
      }, { timeoutMs: 35_000, intervalMs: 600 })
      if (!ready) {
        return { status: 'failed', reasonCode: 'studio_not_ready', message: 'Xiaohongshu editor did not load after file upload.' }
      }

      await dismissXhsGuidePopovers(cdp)

      if (record.title) {
        const safeTitle = normalizeSingleLineTitle(record.title, 20)
        if (safeTitle) {
          await fillEditableFieldVerified(cdp, ['input[placeholder*="填写标题"]', 'input.d-text'], safeTitle)
        }
      }
      const rawText = buildPublishText(record)
      if (rawText) {
        const safeText = truncateUtf16Safe(rawText, 1000)
        await fillEditableFieldVerified(
          cdp,
          ['#post-textarea', '.ql-editor', '[contenteditable="true"]'],
          safeText,
          { dismissEscape: safeText.includes('#') },
        )
      }

      if (record.mode === 'video' && record.coverMode === 'custom' && record.cover?.objectPath) {
        await uploadStagedCover(cdp, record.cover, {
          triggerPattern: '^(设置封面|选择封面|修改封面|上传封面)$',
        })
      }

      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        const ok = await selectXhsVisibility(cdp, visibility)
        if (!ok) {
          return { status: 'failed', reasonCode: 'visibility_guard_failed', message: `Could not confirm Xiaohongshu visibility "${visibility}".` }
        }
      }
      return { message: 'Xiaohongshu note media and caption injected cleanly.' }
    },

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
      await dismissXhsGuidePopovers(cdp)
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        const ok = await selectXhsVisibility(cdp, visibility)
        if (!ok) {
          return { ok: false, status: 'failed', reasonCode: 'visibility_guard_failed', message: `Refusing Xiaohongshu publish: visibility "${visibility}" not confirmed.` }
        }
      }

      // First try closed shadow-root host button XHS-PUBLISH-BTN, else fallback to dual-threshold upload waiter
      let clicked = false
      if (typeof cdp.clickShadowButton === 'function') {
        tracker.clickDispatched = true
        clicked = await cdp.clickShadowButton('XHS-PUBLISH-BTN', /发布/)
        if (!clicked) {
          tracker.clickDispatched = false
        }
      }
      if (!clicked) {
        const waitRes = await waitForUploadAndSubmitReady(cdp, {
          selectors: ['button.publishBtn', 'button', '[role="button"]'],
          patternSource: '^(发布|发布笔记)$',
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
            message: waitRes.message || 'Xiaohongshu Publish button unavailable.',
          }
        }
        const btn = waitRes.button
        tracker.clickDispatched = true
        if (btn.rect && typeof cdp.clickBox === 'function') {
          await cdp.clickBox(btn.rect, { mode: 'human', tag: btn.tag || 'button' })
        } else {
          await cdp.clickPoint(btn.x, btn.y)
        }
      }

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (String(snap.url || '').includes('note-manager') || /(发布成功|笔记已发布)/.test(snap.text || '')) {
          return { published: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.xhs }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'Xiaohongshu note published cleanly.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'Xiaohongshu publish click dispatched without note-manager confirmation.' }
    },

    async saveDraftCdp({ cdp, tracker, signal, uploadTimeoutMs, onProgress }) {
      await dismissXhsGuidePopovers(cdp)
      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['button', '[role="button"]', 'span'],
        patternSource: '^(暂存离开|存草稿|保存草稿)$',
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
          message: waitRes.message || 'Xiaohongshu Save draft button unavailable.',
        }
      }
      const draftBtn = await findPlatformDraftButton(cdp, {
        selectors: ['button', '[role="button"]', 'span'],
        patternSource: '^(暂存离开|存草稿|保存草稿)$',
      })
      const targetBtn = draftBtn || waitRes.button
      if (!targetBtn) {
        return { ok: false, status: 'failed', reasonCode: 'draft_button_unavailable', message: 'Xiaohongshu Save draft button missing.' }
      }
      tracker.clickDispatched = true
      if (targetBtn.rect && typeof cdp.clickBox === 'function') {
        await cdp.clickBox(targetBtn.rect, { mode: 'human', tag: targetBtn.tag || 'button' })
      } else {
        await cdp.clickPoint(targetBtn.x, targetBtn.y)
      }

      await sleep(350)
      await confirmXhsDraftLeaveModal(cdp)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (String(snap.url || '').includes('note-manager') || XHS_DRAFT_SUCCESS_RE.test(snap.text || '')) {
          return { saved: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS.xhs }
        }
        if (await isXhsEditorDismissedToUpload(cdp)) {
          return { saved: true, publishedUrl: PLATFORM_MANAGE_URLS.xhs }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.saved) {
        return { ok: true, status: 'saved_to_platform_draft', publishedUrl: confirmed.publishedUrl, message: 'Saved to Xiaohongshu creator drafts.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'draft_save_ambiguous', message: 'Xiaohongshu Save draft clicked without confirmation.' }
    },
  })
}
