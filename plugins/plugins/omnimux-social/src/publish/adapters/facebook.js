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
import { waitForUploadAndSubmitReady } from './upload-wait.js'

const FB_VISIBILITY_RE = {
  public: /^(public|公开|公開)$/i,
  friends: /^(friends|好友|朋友)$/i,
  private: /^(only me|仅限自己|只限本人)$/i,
  unlisted: /^(only me|仅限自己|只限本人)$/i,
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
        patternSource: "(what's on your mind|create post|分享新鲜事|在想些什麼|建立貼文)",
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
        await fillEditableField(
          cdp,
          [
            '[role="dialog"] [role="textbox"][contenteditable="true"]',
            '[role="dialog"] [aria-label*="What\'s on your mind"]',
            '[role="dialog"] [aria-label*="在想些"]',
            '[role="dialog"] [aria-label*="分享"]',
          ],
          text,
        )
      }

      const visibility = record.visibility || 'private'
      const targetRe = FB_VISIBILITY_RE[visibility] || FB_VISIBILITY_RE.private
      const audBtn = await clickMatchingElement(cdp, {
        selectors: [
          '[role="dialog"] [aria-label*="Edit privacy"]',
          '[role="dialog"] [aria-label*="Select privacy"]',
          '[role="dialog"] [aria-label*="編輯隱私"]',
          '[role="dialog"] [role="button"]',
        ],
        patternSource: '(public|friends|only me|edit privacy|公开|好友|仅限自己|公開|朋友|只限本人)',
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
          patternSource: '^(done|save|完成|保存|儲存)$',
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

    async submitCdp({ cdp, record, tracker, signal, uploadTimeoutMs, onProgress }) {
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

      const waitRes = await waitForUploadAndSubmitReady(cdp, {
        selectors: ['[role="dialog"] [aria-label="Post"]', '[role="dialog"] [aria-label="發佈"]', '[role="dialog"] button'],
        patternSource: '^(post|发布)$',
        maxTotalMs: uploadTimeoutMs,
        signal,
        onProgress,
      })
      const btn = waitRes.ok
        ? waitRes.button
        : await findVisibleElementInFrames(cdp, {
            selectors: ['[role="dialog"] [aria-label="發佈"]', '[role="dialog"] button'],
            patternSource: '^(發佈)$',
            requireEnabled: true,
          })
      if (!btn) {
        return {
          ok: false,
          status: waitRes.status || 'failed',
          reasonCode: waitRes.reasonCode === 'submit_button_missing' ? 'post_button_unavailable' : (waitRes.reasonCode || 'post_button_unavailable'),
          message: waitRes.message || 'Facebook Post button unavailable.',
        }
      }
      tracker.clickDispatched = true
      await cdp.clickPoint(btn.x, btn.y)

      const closed = await waitUntil(async () => {
        const snap = await readCdpPageSnapshot(cdp)
        if (detectHumanAuthChallenge(snap).detected) {
          return { challenge: true }
        }
        if (/(couldn't post|something went wrong|error|failed|发布失败|出错|无法发布|發佈失敗|無法發佈)/i.test(snap.text || '')) {
          return { error: true }
        }
        const dialogBtn = await findVisibleElementInFrames(cdp, {
          selectors: ['[role="dialog"] [aria-label="Post"]', '[role="dialog"] [aria-label="發佈"]', '[role="dialog"] button'],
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
