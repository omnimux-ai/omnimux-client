import { PLATFORM_STUDIO_URLS } from '../../constants.js'
import { SocialError } from '../../errors.js'
import { createTikTokAdapter, detectHumanAuthChallenge } from './tiktok.js'

function createAssistedAdapter({ platform, displayName, studioUrl, supportedModes }) {
  return {
    platform,
    displayName,
    studioUrl,
    capabilities: Object.freeze({
      automationTier: 'browser_assisted',
      supportedModes,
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
          reasonCode: 'needs_human_auth',
          studioUrl,
          message: challenge.message,
        }
      }
      return { ok: true, status: 'preflight', studioUrl, snapshot }
    },

    async injectDraft({ driver, account, profile }) {
      const profileId = profile?.id || account?.profileId
      if (typeof driver?.openUrl === 'function') {
        await driver.openUrl({ profileId, url: studioUrl, background: false })
      }
      return {
        ok: true,
        status: 'awaiting_confirm',
        injected: false,
        handoffMode: 'browser_assisted',
        studioUrl,
        message: `${displayName} opened in isolated profile; complete native composition in the window before confirming status.`,
      }
    },

    async submitDraft() {
      return {
        ok: false,
        status: 'uncertain',
        reasonCode: 'manual_studio_confirmation_required',
        studioUrl,
        ambiguousAfterSubmit: true,
        message: `${displayName} requires operator confirmation inside the opened studio window before resolving record status.`,
      }
    },
  }
}

export function createAdapterRegistry(overrides = {}) {
  const adapters = new Map([
    ['tiktok', overrides.tiktok || createTikTokAdapter()],
    [
      'x',
      overrides.x ||
        createAssistedAdapter({
          platform: 'x',
          displayName: 'X Composer',
          studioUrl: PLATFORM_STUDIO_URLS.x,
          supportedModes: ['text', 'image', 'video'],
        }),
    ],
    [
      'youtube',
      overrides.youtube ||
        createAssistedAdapter({
          platform: 'youtube',
          displayName: 'YouTube Studio',
          studioUrl: PLATFORM_STUDIO_URLS.youtube,
          supportedModes: ['video'],
        }),
    ],
    [
      'instagram',
      overrides.instagram ||
        createAssistedAdapter({
          platform: 'instagram',
          displayName: 'Instagram Web',
          studioUrl: PLATFORM_STUDIO_URLS.instagram,
          supportedModes: ['image', 'video'],
        }),
    ],
  ])

  return {
    get(platform) {
      const adapter = adapters.get(String(platform || '').trim().toLowerCase())
      if (!adapter) {
        throw new SocialError('platform-unsupported', `Unsupported publish platform "${platform}"`)
      }
      return adapter
    },
    listCapabilities() {
      return [...adapters.values()].map((a) => ({
        platform: a.platform,
        displayName: a.displayName,
        studioUrl: a.studioUrl,
        ...a.capabilities,
      }))
    },
  }
}
