import { PLATFORM_STUDIO_URLS } from '../../constants.js'

const AUTH_OR_CAPTCHA_URL_RE = /(\/login|\/signup|\/signin|\/auth|captcha|verify|two[-_]?factor|2fa|arkose)/i
const AUTH_OR_CAPTCHA_TEXT_RE = /(captcha|verify you are human|security verification|two[- ]?factor|2fa|verification code|log in to tiktok|sign in to continue|arkose)/i

export function detectHumanAuthChallenge(pageSnapshot = {}) {
  const url = String(pageSnapshot.url || '')
  const title = String(pageSnapshot.title || '')
  const text = String(pageSnapshot.text || pageSnapshot.content || '')
  if (AUTH_OR_CAPTCHA_URL_RE.test(url)) {
    return {
      detected: true,
      reasonCode: 'needs_human_auth',
      message: 'Browser landed on platform authentication or verification URL; human completion in the isolated profile window is required.',
    }
  }
  if (AUTH_OR_CAPTCHA_TEXT_RE.test(title) || AUTH_OR_CAPTCHA_TEXT_RE.test(text)) {
    return {
      detected: true,
      reasonCode: 'needs_human_auth',
      message: 'Detected login, 2FA, or CAPTCHA gate; automation halted cleanly without attempting any bypass.',
    }
  }
  return { detected: false }
}

/**
 * P0 TikTok Creator Studio browser adapter.
 * All browser control goes exclusively through the injected BrowserEngineDriver.
 */
export function createTikTokAdapter() {
  const studioUrl = PLATFORM_STUDIO_URLS.tiktok

  return {
    platform: 'tiktok',
    displayName: 'TikTok Creator Studio',
    studioUrl,
    capabilities: Object.freeze({
      automationTier: 'p0_browser_studio',
      supportedModes: ['video', 'image'],
      maxCaptionLength: 2200,
    }),

    async inspectSession({ driver, account, profile }) {
      const profileId = profile?.id || account?.profileId
      if (!profileId) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'profile-required',
          studioUrl,
          message: 'Account has no bound isolated browser profile.',
        }
      }

      if (typeof driver?.openUrl === 'function') {
        await driver.openUrl({ profileId, url: studioUrl, background: false })
      }
      const snapshot = typeof driver?.readPage === 'function' ? await driver.readPage({ profileId, url: studioUrl }) : null
      const challenge = detectHumanAuthChallenge(snapshot || {})
      if (challenge.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: challenge.reasonCode,
          studioUrl,
          message: challenge.message,
        }
      }

      return {
        ok: true,
        status: 'preflight',
        studioUrl,
        snapshot,
      }
    },

    async injectDraft({ driver, account, profile, record }) {
      const profileId = profile?.id || account?.profileId
      if (typeof driver?.openUrl === 'function') {
        await driver.openUrl({ profileId, url: studioUrl, background: false })
      }
      const snapshot = typeof driver?.readPage === 'function' ? await driver.readPage({ profileId, url: studioUrl }) : null
      const challenge = detectHumanAuthChallenge(snapshot || {})
      if (challenge.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: challenge.reasonCode,
          studioUrl,
          message: challenge.message,
        }
      }

      if (typeof driver?.injectTikTokDraft === 'function') {
        const res = await driver.injectTikTokDraft({
          profileId,
          studioUrl,
          title: record.title,
          caption: record.caption,
          tags: record.tags,
          media: record.media,
        })
        if (res?.needsHumanAuth) {
          return {
            ok: false,
            status: 'needs_human_auth',
            reasonCode: 'needs_human_auth',
            studioUrl,
            message: res.message || 'Detected human auth or CAPTCHA prompt during injection.',
          }
        }
        if (res?.ok === false) {
          return {
            ok: false,
            status: 'failed',
            reasonCode: res.reasonCode || 'inject-failed',
            studioUrl,
            message: res.message || 'TikTok Studio draft injection failed before confirmation.',
          }
        }
        return {
          ok: true,
          status: 'awaiting_confirm',
          injected: true,
          handoffMode: 'dom_injected',
          studioUrl,
          message: res?.message || 'TikTok Studio draft injected; awaiting single-click operator confirmation.',
        }
      }

      return {
        ok: true,
        status: 'awaiting_confirm',
        injected: false,
        handoffMode: 'browser_assisted',
        studioUrl,
        message: 'Opened TikTok Creator Studio in the isolated browser profile for visual upload review before single-click confirmation.',
      }
    },

    /**
     * Single-click publish boundary: NEVER issues duplicate submit retries.
     * Any post-click ambiguity or timeout resolves cleanly to `uncertain`.
     */
    async submitDraft({ driver, account, profile, record }) {
      const profileId = profile?.id || account?.profileId
      let snapshotBefore = null
      try {
        snapshotBefore = typeof driver?.readPage === 'function' ? await driver.readPage({ profileId, url: studioUrl }) : null
      } catch (err) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'read-page-failed',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: err instanceof Error ? err.message : String(err),
        }
      }
      const challengeBefore = detectHumanAuthChallenge(snapshotBefore || {})
      if (challengeBefore.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          studioUrl,
          ambiguousAfterSubmit: false,
          message: challengeBefore.message,
        }
      }

      if (typeof driver?.submitTikTokPublish === 'function') {
        try {
          const res = await driver.submitTikTokPublish({
            profileId,
            studioUrl,
            recordId: record.id,
          })
          // If click was already dispatched, any ambiguous or challenged follow-up MUST resolve to 'uncertain'
          if (res?.clickDispatched === true && res?.confirmed !== true) {
            return {
              ok: false,
              status: 'uncertain',
              reasonCode: res.needsHumanAuth ? 'post_submit_auth_challenge' : (res.reasonCode || 'post_submit_ambiguous'),
              studioUrl,
              ambiguousAfterSubmit: true,
              message: res.message || 'Publish click was already dispatched; inspect Creator Studio before resolving record status.',
            }
          }
          if (res?.needsHumanAuth) {
            return {
              ok: false,
              status: 'needs_human_auth',
              reasonCode: 'needs_human_auth',
              studioUrl,
              ambiguousAfterSubmit: false,
              message: res.message || 'Human verification triggered prior to publish submit.',
            }
          }
          if (res?.confirmed === true) {
            return {
              ok: true,
              status: 'published',
              studioUrl,
              publishedUrl: res.publishedUrl || studioUrl,
              ambiguousAfterSubmit: false,
              message: res.message || 'TikTok publish confirmed.',
            }
          }
          if (res?.uncertain === true || res?.confirmed === false) {
            return {
              ok: false,
              status: 'uncertain',
              reasonCode: res.reasonCode || 'post_submit_ambiguous',
              studioUrl,
              ambiguousAfterSubmit: true,
              message: res.message || 'Publish outcome was ambiguous; inspect Creator Studio before any manual resolution.',
            }
          }
          return {
            ok: false,
            status: 'failed',
            reasonCode: res?.reasonCode || 'submit-failed',
            studioUrl,
            ambiguousAfterSubmit: false,
            message: res?.message || 'TikTok submit failed prior to dispatching publish click.',
          }
        } catch (err) {
          const errText = err instanceof Error ? err.message : String(err)
          const clicked = Boolean(err && typeof err === 'object' && ('clickDispatched' in err ? err.clickDispatched : 'ambiguousAfterSubmit' in err ? err.ambiguousAfterSubmit : false))
          if (clicked) {
            return {
              ok: false,
              status: 'uncertain',
              reasonCode: 'post_submit_error',
              studioUrl,
              ambiguousAfterSubmit: true,
              message: `Publish state became uncertain after single-click submit: ${errText}`,
            }
          }
          return {
            ok: false,
            status: 'failed',
            reasonCode: 'submit-failed',
            studioUrl,
            ambiguousAfterSubmit: false,
            message: errText,
          }
        }
      }

      // Interactive DOM click bridge not active in standalone IPC mode: hand off honestly.
      return {
        ok: false,
        status: 'uncertain',
        reasonCode: 'manual_studio_confirmation_required',
        studioUrl,
        ambiguousAfterSubmit: true,
        message: 'Automatic final Post click is not active in headless IPC mode; verify post status inside TikTok Creator Studio window and resolve manually.',
      }
    },
  }
}
