import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SocialError } from '../../errors.js'
import { createBilibiliAdapter } from './bilibili.js'
import { createDouyinAdapter } from './douyin.js'
import { createFacebookAdapter } from './facebook.js'
import { createInstagramAdapter } from './instagram.js'
import { createKuaishouAdapter } from './kuaishou.js'
import { createTikTokAdapter } from './tiktok.js'
import { createWechatChannelsAdapter } from './wechat-channels.js'
import { createXAdapter } from './x.js'
import { createXhsAdapter } from './xhs.js'
import { createYouTubeAdapter } from './youtube.js'

export function createAdapterRegistry(overrides = {}) {
  const adapters = new Map([
    ['tiktok', overrides.tiktok || createTikTokAdapter()],
    ['x', overrides.x || createXAdapter()],
    ['youtube', overrides.youtube || createYouTubeAdapter()],
    ['instagram', overrides.instagram || createInstagramAdapter()],
    ['facebook', overrides.facebook || createFacebookAdapter()],
    ['douyin', overrides.douyin || createDouyinAdapter()],
    ['xhs', overrides.xhs || createXhsAdapter()],
    ['kuaishou', overrides.kuaishou || createKuaishouAdapter()],
    ['wechat-channels', overrides['wechat-channels'] || createWechatChannelsAdapter()],
    ['bilibili', overrides.bilibili || createBilibiliAdapter()],
  ])

  return {
    get(platform) {
      const canonical = normalizePlatformId(platform)
      const adapter = canonical ? adapters.get(canonical) : null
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
