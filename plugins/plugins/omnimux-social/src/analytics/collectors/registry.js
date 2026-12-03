import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { SocialError } from '../../errors.js'
import { createBilibiliCollector } from './bilibili.js'
import { createDouyinCollector } from './douyin.js'
import { createFacebookCollector } from './facebook.js'
import { createInstagramCollector } from './instagram.js'
import { createKuaishouCollector } from './kuaishou.js'
import { createTikTokCollector } from './tiktok.js'
import { createWechatChannelsCollector } from './wechat-channels.js'
import { createXCollector } from './x.js'
import { createXhsCollector } from './xhs.js'
import { createYouTubeCollector } from './youtube.js'

/**
 * Registry of all 10 clean-room local browser analytics collectors.
 */
export function createAnalyticsCollectorRegistry() {
  const collectors = new Map()
  for (const collector of [
    createTikTokCollector(),
    createXCollector(),
    createYouTubeCollector(),
    createInstagramCollector(),
    createFacebookCollector(),
    createDouyinCollector(),
    createXhsCollector(),
    createKuaishouCollector(),
    createWechatChannelsCollector(),
    createBilibiliCollector(),
  ]) {
    collectors.set(collector.platform, collector)
  }

  return {
    get(platform) {
      const normalized = normalizePlatformId(platform)
      const hit = collectors.get(normalized)
      if (!hit) throw new SocialError('invalid-input', `No analytics collector registered for platform "${platform}"`)
      return hit
    },
    listPlatforms() {
      return [...collectors.keys()]
    },
  }
}
