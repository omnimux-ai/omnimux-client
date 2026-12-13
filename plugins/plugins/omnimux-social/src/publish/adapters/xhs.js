import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  clickMatchingElement,
  createPlatformPublishAdapter,
  dismissOptionalModals,
  fillEditableField,
  findVisibleElementInFrames,
  readCdpPageSnapshot,
  sleep,
  uploadStagedCover,
  uploadStagedMedia,
  waitUntil,
} from './common.js'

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

      if (record.title) {
        await fillEditableField(cdp, ['input[placeholder*="填写标题"]', 'input.d-text'], record.title.slice(0, 20))
      }
      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['#post-textarea', '.ql-editor', '[contenteditable="true"]'], text)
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

    async submitCdp({ cdp, record, tracker }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        const ok = await selectXhsVisibility(cdp, visibility)
        if (!ok) {
          return { ok: false, status: 'failed', reasonCode: 'visibility_guard_failed', message: `Refusing Xiaohongshu publish: visibility "${visibility}" not confirmed.` }
        }
      }

      // First try closed shadow-root host button XHS-PUBLISH-BTN, else fallback to standard light-DOM publish button
      let clicked = false
      if (typeof cdp.clickShadowButton === 'function') {
        tracker.clickDispatched = true
        clicked = await cdp.clickShadowButton('XHS-PUBLISH-BTN', /发布/)
        if (!clicked) {
          tracker.clickDispatched = false
        }
      }
      if (!clicked) {
        const btn = await waitUntil(
          () => findVisibleElementInFrames(cdp, {
            selectors: ['button.publishBtn', 'button', '[role="button"]'],
            patternSource: '^(发布|发布笔记)$',
            requireEnabled: true,
          }),
          { timeoutMs: 25_000, intervalMs: 600 },
        )
        if (!btn) {
          return { ok: false, status: 'failed', reasonCode: 'publish_button_unavailable', message: 'Xiaohongshu Publish button unavailable.' }
        }
        tracker.clickDispatched = true
        await cdp.clickPoint(btn.x, btn.y)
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
  })
}
