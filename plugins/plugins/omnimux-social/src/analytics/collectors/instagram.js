import {
  cleanHandleSegment,
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileStats,
  normalizeTimestampMs,
  parseHumanCount,
  walkJsonNodes,
} from './common.js'

export function parseInstagramPayloads(responses = []) {
  const items = []
  let stats = null
  for (const resp of responses) {
    const json = resp?.json
    if (!json) continue
    const userNodes = walkJsonNodes(json, (n) => Boolean(n.edge_followed_by || typeof n.follower_count !== 'undefined'))
    for (const u of userNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(u.edge_followed_by?.count, u.follower_count),
        followingCount: firstFiniteMetric(u.edge_follow?.count, u.following_count),
        worksCount: firstFiniteMetric(u.edge_owner_to_timeline_media?.count, u.media_count),
      })
    }
    const mediaNodes = walkJsonNodes(json, (n) => Boolean(
      (n.shortcode || n.code) && (n.taken_at_timestamp || n.taken_at || n.edge_liked_by || typeof n.like_count !== 'undefined')
    ))
    for (const m of mediaNodes) {
      const id = String(m.shortcode || m.code || m.id || '').trim()
      if (!id) continue
      const caption = m.edge_media_to_caption?.edges?.[0]?.node?.text || m.caption?.text || ''
      items.push({
        itemId: id,
        title: String(caption).trim().slice(0, 180),
        mediaType: m.is_video || m.media_type === 2 ? 'video' : 'image',
        url: `https://www.instagram.com/p/${m.shortcode || m.code}/`,
        publishedAtMs: normalizeTimestampMs(m.taken_at_timestamp ?? m.taken_at),
        viewCount: firstFiniteMetric(m.video_view_count, m.play_count, m.view_count),
        likeCount: firstFiniteMetric(m.edge_liked_by?.count, m.edge_media_preview_like?.count, m.like_count),
        commentCount: firstFiniteMetric(m.edge_media_to_comment?.count, m.comment_count),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createInstagramCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'instagram',
    urlPatterns: [/\/api\/v1\/users\/web_profile_info/i, /\/graphql\/query/i, /\/api\/v1\/feed\/user/i],
    resolveTargetUrl(account) {
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://www.instagram.com/${uid}/` : 'https://www.instagram.com/'
    },
    parseNetworkResponses(responses) {
      return parseInstagramPayloads(responses)
    },
    async extractDomAndSsr({ cdp }) {
      const dom = await cdp.evalMain(`(() => {
        const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
        const nums = [...document.querySelectorAll('header section ul li')].map((li) => String(li.innerText || '').trim());
        const domPosts = [];
        for (const a of document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/(?:p|reel)\\/([A-Za-z0-9_-]+)/);
          if (!m) continue;
          const img = a.querySelector('img');
          domPosts.push({
            itemId: m[1],
            title: String(img?.getAttribute('alt') || '').trim().slice(0, 160),
            mediaType: href.includes('/reel/') ? 'video' : 'image',
            url: 'https://www.instagram.com' + href,
          });
        }
        return { metaDesc, nums, domPosts };
      })()`).catch(() => null)
      const worksCount = parseHumanCount(dom?.nums?.[0])
      const followerCount = parseHumanCount(dom?.nums?.[1])
      const followingCount = parseHumanCount(dom?.nums?.[2])
      return {
        source: 'cdp_dom',
        profileStats: { followerCount, followingCount, worksCount },
        items: dom?.domPosts || [],
      }
    },
  })
}
