import { PLATFORM_MANAGE_URLS, PLATFORM_STUDIO_URLS } from '../../constants.js'
import {
  buildPublishText,
  clickMatchingElement,
  createPlatformPublishAdapter,
  detectHumanAuthChallenge,
  fillEditableField,
  findVisibleElementInFrames,
  readCdpPageSnapshot,
  sleep,
  uploadStagedMedia,
  waitUntil,
} from './common.js'

const FB_VISIBILITY_RE = {
  public: /^(public|公开)$/i,
  friends: /^(friends|好友)$/i,
  private: /^(only me|仅限自己)$/i,
  unlisted: /^(only me|仅限自己)$/i,
}

export function createFacebookAdapter() {
  return createPlatformPublishAdapter({
    platform: 'facebook',
    displayName: 'Facebook Composer',
    studioUrl: PLATFORM_STUDIO_URLS.facebook,
    urlHint: 'facebook.com',
    supportedModes: ['text', 'image', 'video'],

    async injectCdp({ cdp, record }) {
      await clickMatchingElement(cdp, {
        selectors: ['[role="button"]', 'button'],
        patternSource: "(what's on your mind|create post|分享新鲜事)",
      })
      await sleep(600)

      if (Array.isArray(record.media) && record.media.length > 0) {
        const up = await uploadStagedMedia(cdp, record.media, { timeoutMs: 15_000 })
        if (!up.uploaded) {
          return { status: 'failed', reasonCode: 'upload_input_missing', message: up.error || 'Facebook file input missing' }
        }
      }

      const text = buildPublishText(record)
      if (text) {
        await fillEditableField(cdp, ['[role="dialog"] [role="textbox"][contenteditable="true"]', '[role="dialog"] [aria-label*="What\'s on your mind"]'], text)
      }

      const visibility = record.visibility || 'private'
      const targetRe = FB_VISIBILITY_RE[visibility] || FB_VISIBILITY_RE.private
      const audBtn = await clickMatchingElement(cdp, {
        selectors: ['[role="dialog"] [aria-label*="Edit privacy"]', '[role="dialog"] [aria-label*="Select privacy"]', '[role="dialog"] [role="button"]'],
        patternSource: '(public|friends|only me|edit privacy|公开|好友|仅限自己)',
      })
      if (audBtn) {
        await sleep(400)
        await clickMatchingElement(cdp, {
          selectors: ['[role="dialog"] [role="radio"]', '[role="dialog"] [role="menuitem"]', '[role="dialog"] span'],
          patternSource: targetRe.source,
          patternFlags: targetRe.flags || 'i',
        })
        await sleep(300)
        await clickMatchingElement(cdp, {
          selectors: ['[role="dialog"] [role="button"]', '[role="dialog"] button'],
          patternSource: '^(done|save|完成|保存)$',
        })
      }

      if (visibility !== 'public') {
        const check = await findVisibleElementInFrames(cdp, {
          selectors: ['[role="dialog"] [role="button"]'],
          patternSource: targetRe.source,
          patternFlags: targetRe.flags || 'i',
        })
        if (!check) {
          return {
            status: 'failed',
            reasonCode: 'visibility_guard_failed',
            message: `Could not confirm Facebook privacy "${visibility}".`,
          }
        }
      }
      return { message: 'Facebook composer prepared and verified.' }
    },

    async submitCdp({ cdp, record, tracker }) {
      const visibility = record.visibility || 'private'
      if (visibility !== 'public') {
        const targetRe = FB_VISIBILITY_RE[visibility] || FB_VISIBILITY_RE.private
        const check = await findVisibleElementInFrames(cdp, {
          selectors: ['[role="dialog"] [role="button"]'],
          patternSource: targetRe.source,
          patternFlags: targetRe.flags || 'i',
        })
        if (!check) {
          return { ok: false, status: 'failed', reasonCode: 'visibility_guard_failed', message: `Refusing Facebook submit without confirmed privacy "${visibility}".` }
        }
      }

      const btn = await waitUntil(
        () => findVisibleElementInFrames(cdp, {
          selectors: ['[role="dialog"] [aria-label="Post"]', '[role="dialog"] button'],
          patternSource: '^(post|发布)$',
          requireEnabled: true,
        }),
        { timeoutMs: 20_000, intervalMs: 500 },
      )
      if (!btn) {
        return { ok: false, status: 'failed', reasonCode: 'post_button_unavailable', message: 'Facebook Post button unavailable.' }
      }
      tracker.clickDispatched = true
      await cdp.clickPoint(btn.x, btn.y)

      const closed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (detectHumanAuthChallenge(snap).detected) {
          return { challenge: true }
        }
        if (/(couldn't post|something went wrong|error|failed|发布失败|出错|无法发布)/i.test(snap.text || '')) {
          return { error: true }
        }
        const dialogBtn = await findVisibleElementInFrames(cdp, {
          selectors: ['[role="dialog"] [aria-label="Post"]', '[role="dialog"] button'],
          patternSource: '^(post|发布)$',
        })
        if (!dialogBtn) {
          return { published: true, publishedUrl: PLATFORM_MANAGE_URLS.facebook }
        }
        return null
      }, { timeoutMs: 25_000, intervalMs: 600 })

      if (closed?.challenge) {
        return { ok: false, status: 'uncertain', reasonCode: 'post_submit_auth_challenge', message: 'Facebook security check appeared after clicking Post; inspect manually.' }
      }
      if (closed?.error) {
        return { ok: false, status: 'uncertain', reasonCode: 'post_submit_error', message: 'Facebook reported a post error after clicking Post; verify studio status manually.' }
      }
      if (closed?.published) {
        return { ok: true, status: 'published', publishedUrl: closed.publishedUrl, message: 'Facebook post published.' }
      }
      return { ok: false, status: 'uncertain', reasonCode: 'post_submit_ambiguous', message: 'Facebook Post dispatched without dialog close confirmation.' }
    },
  })
}
