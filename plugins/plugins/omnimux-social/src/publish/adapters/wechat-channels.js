import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  createPlatformPublishAdapter,
  dismissOptionalModals,
  fillEditableField,
  findVisibleElementInFrames,
  readCdpPageSnapshot,
  uploadStagedCover,
  uploadStagedMedia,
  waitUntil,
} from './common.js'

export function createWechatChannelsAdapter() {
  return createPlatformPublishAdapter({
    platform: 'wechat-channels',
    displayName: '微信视频号助手',
    studioUrl: PLATFORM_STUDIO_URLS['wechat-channels'],
    urlHint: 'channels.weixin.qq.com',
    supportedModes: ['video', 'image'],

    async injectCdp({ cdp, record }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        return {
          status: 'failed',
          reasonCode: 'visibility_unsupported',
          message: `WeChat Channels creator studio only supports public video publishing (requested "${visibility}").`,
        }
      }
      await dismissOptionalModals(cdp)

      // Pierces wujie shadow DOM boundaries via DOM.getDocument({ depth: -1, pierce: true })
      const upload = await uploadStagedMedia(cdp, record.media, { timeoutMs: 25_000 })
      if (!upload.uploaded && Array.isArray(record.media) && record.media.length > 0) {
        return { status: 'failed', reasonCode: 'upload_input_missing', message: upload.error || 'WeChat Channels file input missing in wujie shadow tree' }
      }

      const ready = await waitUntil(async () => {
        const res = await cdp.evalAllFrames(`Boolean(document.querySelector('.input-editor, [contenteditable="true"]'))`)
        return res.some((r) => r?.value === true)
      }, { timeoutMs: 35_000, intervalMs: 600 })
      if (!ready) {
        return { status: 'failed', reasonCode: 'studio_not_ready', message: 'WeChat Channels .input-editor did not appear.' }
      }

      if (record.title) {
        await fillEditableField(cdp, ['input[placeholder*="短标题"]', 'input[placeholder*="标题"]'], record.title.slice(0, 16))
      }
      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['.input-editor', '[contenteditable="true"]'], text)
      }

      if (record.mode === 'video' && record.coverMode === 'custom' && record.cover?.objectPath) {
        await uploadStagedCover(cdp, record.cover, {
          triggerPattern: '^(更换封面|设置封面|上传封面)$',
        })
      }
      return { message: 'WeChat Channels media and caption staged inside isolated studio tab.' }
    },

    async submitCdp({ cdp, record, tracker }) {
      const visibility = record.visibility || 'public'
      if (visibility !== 'public') {
        return { ok: false, status: 'failed', reasonCode: 'visibility_unsupported', message: `WeChat Channels only supports public visibility (requested "${visibility}").` }
      }
      const btn = await waitUntil(
        () => findVisibleElementInFrames(cdp, {
          selectors: ['button', '.weui-desktop-btn_primary', '[role="button"]'],
          patternSource: '^(发表|发布)$',
          requireEnabled: true,
        }),
        { timeoutMs: 35_000, intervalMs: 700 },
      )
      if (!btn) {
        return { ok: false, status: 'failed', reasonCode: 'publish_button_unavailable', message: 'WeChat Channels 发表 button remained disabled or missing.' }
      }
      tracker.clickDispatched = true
      await cdp.clickPoint(btn.x, btn.y)

      const confirmed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (String(snap.url || '').includes('/platform/post/list') || /(已发表|发表成功)/.test(snap.text || '')) {
          return { published: true, publishedUrl: snap.url || PLATFORM_MANAGE_URLS['wechat-channels'] }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (confirmed?.published) {
        return { ok: true, status: 'published', publishedUrl: confirmed.publishedUrl, message: 'WeChat Channels post published and confirmed.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'WeChat Channels submit dispatched without post-list confirmation.' }
    },
  })
}
