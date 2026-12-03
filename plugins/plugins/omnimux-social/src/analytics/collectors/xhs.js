import {
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileStats,
  normalizeTimestampMs,
  parseHumanCount,
  walkJsonNodes,
} from './common.js'

export function parseXhsPayloads(responses = [], initialState = null) {
  const items = []
  let stats = null
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (initialState && typeof initialState === 'object') jsonSources.push(initialState)

  for (const json of jsonSources) {
    const profileNodes = walkJsonNodes(json, (n) => (
      typeof n.fans !== 'undefined' || typeof n.fans_count !== 'undefined' || typeof n.note_num !== 'undefined'
    ))
    for (const p of profileNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(p.fans, p.fans_count, p.followerCount),
        followingCount: firstFiniteMetric(p.follows, p.followingCount),
        totalLikes: firstFiniteMetric(p.liked, p.interaction),
        worksCount: firstFiniteMetric(p.note_num, p.notes_count),
      })
    }

    const noteNodes = walkJsonNodes(json, (n) => (
      Boolean((n.note_id || n.id) && (typeof n.likes !== 'undefined' || typeof n.liked_count !== 'undefined' || typeof n.view_count !== 'undefined' || typeof n.display_title === 'string'))
    ))
    for (const n of noteNodes) {
      const id = String(n.note_id || n.id || '').trim()
      if (!/^[a-f0-9]{16,32}$/i.test(id)) continue
      const inter = n.interact_info || n
      items.push({
        itemId: id,
        title: String(n.display_title || n.title || n.desc || '').trim().slice(0, 180),
        mediaType: n.type === 'video' ? 'video' : 'image',
        url: `https://www.xiaohongshu.com/explore/${id}`,
        publishedAtMs: normalizeTimestampMs(n.time ?? n.create_time ?? n.publish_time),
        viewCount: firstFiniteMetric(inter.view_count, n.view_count),
        likeCount: firstFiniteMetric(inter.liked_count, inter.likes, n.likes),
        commentCount: firstFiniteMetric(inter.comment_count, inter.comments_count, n.comments_count),
        collectCount: firstFiniteMetric(inter.collected_count, n.collect_count),
        shareCount: firstFiniteMetric(inter.share_count, n.shared_count),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createXhsCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'xhs',
    urlPatterns: [/\/web_api\/sns\/v\d\/creator\/note/i, /\/api\/sns\/web\/v1\/user_posted/i, /\/user\/selfinfo/i, /\/creator\/data/i],
    resolveTargetUrl() {
      return 'https://creator.xiaohongshu.com/new/note-manager'
    },
    parseNetworkResponses(responses) {
      return parseXhsPayloads(responses, null)
    },
    async extractDomAndSsr({ cdp }) {
      const dom = await cdp.evalMain(`(() => {
        let initialState = null;
        try {
          if (window.__INITIAL_STATE__) initialState = window.__INITIAL_STATE__;
        } catch {}
        const domPosts = [];
        for (const row of document.querySelectorAll('.note-item, [data-note-id]')) {
          const id = row.getAttribute('data-note-id') || '';
          const title = row.querySelector('.title, .note-title')?.innerText || '';
          const nums = [...row.querySelectorAll('.count, .metric-value, span')].map((el) => (el.innerText || '').trim());
          if (id) {
            domPosts.push({ itemId: id, title: String(title).trim(), nums });
          }
        }
        const fansText = document.body ? (document.body.innerText || '').match(/(\\d+(?:\\.\\d+)?[wWkKmM万亿]?)\\s*粉丝/)?.[1] : null;
        return { initialState, fansText, domPosts };
      })()`).catch(() => null)

      const ssr = dom?.initialState ? parseXhsPayloads([], dom.initialState) : { items: [], profileStats: null }
      const domItems = (dom?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        mediaType: 'image',
        viewCount: parseHumanCount(p.nums?.[0]),
        likeCount: parseHumanCount(p.nums?.[1]),
      }))
      return {
        source: dom?.initialState ? 'cdp_ssr' : 'cdp_dom',
        items: dedupeWorks([...ssr.items, ...domItems]),
        profileStats: mergeProfileStats(ssr.profileStats, {
          followerCount: parseHumanCount(dom?.fansText),
        }),
      }
    },
  })
}
