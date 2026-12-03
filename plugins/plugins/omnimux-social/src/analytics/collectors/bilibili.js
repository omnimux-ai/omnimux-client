import {
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileStats,
  normalizeTimestampMs,
  parseHumanCount,
  walkJsonNodes,
} from './common.js'

export function parseBilibiliPayloads(responses = []) {
  const items = []
  let stats = null
  for (const resp of responses) {
    const json = resp?.json
    if (!json) continue
    const navNodes = walkJsonNodes(json, (n) => (
      typeof n.follower !== 'undefined' || typeof n.total_fans !== 'undefined' || typeof n.arc_count !== 'undefined'
    ))
    for (const u of navNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(u.follower, u.total_fans),
        followingCount: firstFiniteMetric(u.following),
        worksCount: firstFiniteMetric(u.arc_count, u.video),
      })
    }
    const arcNodes = walkJsonNodes(json, (n) => (
      Boolean((n.Archive || n.bvid) && (n.stat || n.Archive?.bvid))
    ))
    for (const node of arcNodes) {
      const arc = node.Archive || node
      const stat = node.stat || arc.stat || {}
      const id = String(arc.bvid || arc.aid || '').trim()
      if (!id) continue
      items.push({
        itemId: id,
        title: String(arc.title || '').trim().slice(0, 180),
        mediaType: 'video',
        url: arc.bvid ? `https://www.bilibili.com/video/${arc.bvid}` : null,
        coverUrl: arc.cover || null,
        publishedAtMs: normalizeTimestampMs(arc.ptime ?? arc.ctime),
        viewCount: firstFiniteMetric(stat.view, stat.play),
        likeCount: firstFiniteMetric(stat.like),
        commentCount: firstFiniteMetric(stat.reply, stat.comment),
        shareCount: firstFiniteMetric(stat.share),
        collectCount: firstFiniteMetric(stat.favorite, stat.collect),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createBilibiliCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'bilibili',
    urlPatterns: [/\/x\/web\/archives/i, /\/x\/relation\/stat/i, /\/x\/space\/v2\/navnum/i, /creator\/home/i],
    resolveTargetUrl() {
      return 'https://member.bilibili.com/platform/upload-manager/article'
    },
    parseNetworkResponses(responses) {
      return parseBilibiliPayloads(responses)
    },
    async extractDomAndSsr({ cdp }) {
      const dom = await cdp.evalMain(`(() => {
        const fansText = document.body ? (document.body.innerText || '').match(/(\\d+(?:\\.\\d+)?[wWkKmM万亿]?)\\s*粉丝/)?.[1] : null;
        const domPosts = [];
        for (const a of document.querySelectorAll('a[href*="/video/BV"]')) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/(BV[0-9A-Za-z]+)/);
          if (!m) continue;
          domPosts.push({
            itemId: m[1],
            title: String(a.getAttribute('title') || a.innerText || '').trim().slice(0, 160),
            url: 'https://www.bilibili.com/video/' + m[1],
          });
        }
        return { fansText, domPosts };
      })()`).catch(() => null)
      return {
        source: 'cdp_dom',
        profileStats: { followerCount: parseHumanCount(dom?.fansText) },
        items: dom?.domPosts || [],
      }
    },
  })
}
