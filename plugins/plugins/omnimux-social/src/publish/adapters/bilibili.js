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
  uploadStagedMedia,
  waitUntil,
} from './common.js'

const BILI_DYNAMIC_URL = 'https://t.bilibili.com/'

async function selectBilibiliVisibility(cdp, visibility) {
  if (visibility !== 'private') return true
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
  return Boolean(hit && verified.some((r) => r?.value === true))
}

export function createBilibiliAdapter() {
  return createPlatformPublishAdapter({
    platform: 'bilibili',
    displayName: '哔哩哔哩创作中心',
    studioUrl: PLATFORM_STUDIO_URLS.bilibili,
    urlHint: 'bilibili.com',
    supportedModes: ['video', 'image', 'text'],

    async injectCdp({ cdp, driver, account, profile, record }) {
      const profileId = profile?.id || account?.profileId
      if (record.mode !== 'video') {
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

      const visibility = record.visibility || 'public'
      if (visibility === 'private') {
        const ok = await selectBilibiliVisibility(cdp, visibility)
        if (!ok) {
          return { status: 'failed', reasonCode: 'visibility_guard_failed', message: 'Could not confirm Bilibili private visibility option.' }
        }
      }
      return { message: 'Bilibili video uploaded and form filled cleanly.' }
    },

    async submitCdp({ cdp, record, tracker }) {
      const visibility = record.visibility || 'public'
      if (visibility === 'private' && record.mode === 'video') {
        const ok = await selectBilibiliVisibility(cdp, visibility)
        if (!ok) {
          return { ok: false, status: 'failed', reasonCode: 'visibility_guard_failed', message: 'Refusing Bilibili video submit without confirmed private visibility.' }
        }
      }

      const btn = await waitUntil(
        () => findVisibleElementInFrames(cdp, {
          selectors: ['button', '.submit-add', '[role="button"]'],
          patternSource: '^(立即投稿|发布|发送)$',
          requireEnabled: true,
        }),
        { timeoutMs: 30_000, intervalMs: 600 },
      )
      if (!btn) {
        return { ok: false, status: 'failed', reasonCode: 'publish_button_unavailable', message: 'Bilibili submit button unavailable.' }
      }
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
  })
}
