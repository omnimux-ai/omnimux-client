import {
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileStats,
  normalizeTimestampMs,
  parseHumanCount,
  walkJsonNodes,
} from './common.js'

export function parseKuaishouPayloads(responses = []) {
  const items = []
  let stats = null
  for (const resp of responses) {
    const json = resp?.json
    if (!json) continue
    const ownerNodes = walkJsonNodes(json, (n) => Boolean(n.ownerCount || typeof n.fan !== 'undefined'))
    for (const o of ownerNodes) {
      const oc = o.ownerCount || o
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(oc.fan, oc.fansCount),
        followingCount: firstFiniteMetric(oc.follow),
        worksCount: firstFiniteMetric(oc.photo, oc.photoCount),
      })
    }
    const workNodes = walkJsonNodes(json, (n) => Boolean((n.photoId || n.id) && (typeof n.viewCount !== 'undefined' || typeof n.likeCount !== 'undefined' || typeof n.realLikeCount !== 'undefined')))
    for (const w of workNodes) {
      const id = String(w.photoId || w.id || '').trim()
      if (!id || id.length < 6) continue
      items.push({
        itemId: id,
        title: String(w.caption || w.title || '').trim().slice(0, 180),
        mediaType: 'video',
        url: w.photoUrl || `https://www.kuaishou.com/short-video/${id}`,
        publishedAtMs: normalizeTimestampMs(w.timestamp ?? w.uploadTime ?? w.createTime),
        viewCount: firstFiniteMetric(w.viewCount, w.playCount),
        likeCount: firstFiniteMetric(w.likeCount, w.realLikeCount),
        commentCount: firstFiniteMetric(w.commentCount),
        shareCount: firstFiniteMetric(w.shareCount),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createKuaishouCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'kuaishou',
    urlPatterns: [/\/rest\/cp\/works\/v2\/video\/pc\/list/i, /\/graphql/i, /visionProfilePhotoList/i],
    resolveTargetUrl() {
      return 'https://cp.kuaishou.com/article/manage/video'
    },
    parseNetworkResponses(responses) {
      return parseKuaishouPayloads(responses)
    },
    async extractDomAndSsr({ cdp }) {
      const dom = await cdp.evalMain(`(() => {
        const fansText = document.body ? (document.body.innerText || '').match(/(\\d+(?:\\.\\d+)?[wWkKmM万亿]?)\\s*粉丝/)?.[1] : null;
        const domPosts = [];
        for (const el of document.querySelectorAll('[data-photo-id], .video-item')) {
          const id = el.getAttribute('data-photo-id') || '';
          if (!id) continue;
          const title = el.querySelector('.title, .caption')?.innerText || '';
          domPosts.push({ itemId: id, title: String(title).trim().slice(0, 160) });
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
