import {
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileStats,
  normalizeTimestampMs,
  parseHumanCount,
  walkJsonNodes,
} from './common.js'

export function parseWechatChannelsPayloads(responses = []) {
  const items = []
  let stats = null
  for (const resp of responses) {
    const json = resp?.json
    if (!json) continue
    const userNodes = walkJsonNodes(json, (n) => (
      typeof n.fansCount !== 'undefined' || typeof n.feedsCount !== 'undefined'
    ))
    for (const u of userNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(u.fansCount),
        worksCount: firstFiniteMetric(u.feedsCount),
      })
    }
    const postNodes = walkJsonNodes(json, (n) => (
      Boolean((n.objectId || n.exportId) && (typeof n.readCount !== 'undefined' || typeof n.likeCount !== 'undefined' || n.desc))
    ))
    for (const p of postNodes) {
      const id = String(p.objectId || p.exportId || '').trim()
      if (!id) continue
      const titleText = typeof p.desc === 'string'
        ? p.desc
        : (p.desc?.description || p.title || '')
      items.push({
        itemId: id,
        title: String(titleText).trim().slice(0, 180),
        mediaType: 'video',
        publishedAtMs: normalizeTimestampMs(p.createTime),
        viewCount: firstFiniteMetric(p.readCount, p.playCount),
        likeCount: firstFiniteMetric(p.likeCount),
        commentCount: firstFiniteMetric(p.commentCount),
        shareCount: firstFiniteMetric(p.forwardCount, p.shareCount),
        collectCount: firstFiniteMetric(p.favCount),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createWechatChannelsCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'wechat-channels',
    urlPatterns: [/\/cgi-bin\/mmfinderassistant-bin\/post\/post_list/i, /\/cgi-bin\/mmfinderassistant-bin\/auth\/auth_data/i, /mmfinderassistant-bin/i],
    resolveTargetUrl() {
      return 'https://channels.weixin.qq.com/platform/post/list'
    },
    parseNetworkResponses(responses) {
      return parseWechatChannelsPayloads(responses)
    },
    async extractDomAndSsr({ cdp }) {
      const dom = await cdp.evalMain(`(() => {
        const txt = document.body ? String(document.body.innerText || '') : '';
        const fansMatch = txt.match(/(\\d+(?:\\.\\d+)?[wWkKmM万亿]?)\\s*粉丝/);
        return { fansText: fansMatch ? fansMatch[1] : null };
      })()`).catch(() => null)
      return {
        source: 'cdp_dom',
        profileStats: { followerCount: parseHumanCount(dom?.fansText) },
        items: [],
      }
    },
  })
}
