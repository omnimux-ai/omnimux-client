import {
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileStats,
  normalizeTimestampMs,
  parseHumanCount,
  walkJsonNodes,
} from './common.js'

export function parseDouyinPayloads(responses = [], renderData = null) {
  const items = []
  let stats = null
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (renderData && typeof renderData === 'object') jsonSources.push(renderData)

  for (const json of jsonSources) {
    const userNodes = walkJsonNodes(json, (n) => (
      typeof n.follower_count !== 'undefined' || typeof n.fans_count !== 'undefined' || typeof n.total_favorited !== 'undefined'
    ))
    for (const u of userNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(u.follower_count, u.fans_count),
        followingCount: firstFiniteMetric(u.following_count),
        totalLikes: firstFiniteMetric(u.total_favorited, u.favorited_count),
        worksCount: firstFiniteMetric(u.aweme_count, u.item_count),
      })
    }

    const workNodes = walkJsonNodes(json, (n) => (
      Boolean((n.aweme_id || n.item_id_plain) && (n.statistics || n.metrics || typeof n.create_time !== 'undefined' || n.desc))
    ))
    for (const w of workNodes) {
      const id = String(w.aweme_id || w.item_id_plain || w.id || '').trim()
      if (!/^\d{6,25}$/.test(id)) continue
      const st = w.statistics || w.metrics || {}
      items.push({
        itemId: id,
        title: String(w.desc || w.title || '').trim().slice(0, 180),
        mediaType: w.images?.length ? 'image' : 'video',
        url: `https://www.douyin.com/video/${id}`,
        publishedAtMs: normalizeTimestampMs(w.create_time),
        viewCount: firstFiniteMetric(st.play_count, st.view_count),
        likeCount: firstFiniteMetric(st.digg_count, st.like_count),
        commentCount: firstFiniteMetric(st.comment_count),
        shareCount: firstFiniteMetric(st.share_count),
        collectCount: firstFiniteMetric(st.collect_count),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createDouyinCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'douyin',
    urlPatterns: [/\/aweme\/v1\/web\/aweme\/post/i, /\/janus\/douyin\/creator/i, /\/creator\/item\/list/i, /\/user\/profile\/self/i],
    resolveTargetUrl() {
      return 'https://www.douyin.com/user/self'
    },
    parseNetworkResponses(responses) {
      return parseDouyinPayloads(responses, null)
    },
    async extractDomAndSsr({ cdp }) {
      const raw = await cdp.evalMain(`(() => {
        let renderData = null;
        try {
          const el = document.querySelector('script#RENDER_DATA');
          if (el && el.textContent) renderData = JSON.parse(decodeURIComponent(el.textContent));
        } catch {}
        const read = (sel) => {
          const el = document.querySelector(sel);
          return el ? String(el.innerText || el.textContent || '').trim() : null;
        };
        const domPosts = [];
        for (const a of document.querySelectorAll('a[href*="/video/"]')) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/video\\/(\\d{6,25})/);
          if (!m) continue;
          const likesEl = a.querySelector('span[class*="count"], strong');
          domPosts.push({
            itemId: m[1],
            title: String(a.getAttribute('title') || a.innerText || '').trim().slice(0, 160),
            url: href.startsWith('http') ? href : ('https://www.douyin.com' + href),
            likes: likesEl ? String(likesEl.innerText || '').trim() : null,
          });
        }
        return {
          renderData,
          followers: read('[data-e2e="user-info-fans"]'),
          following: read('[data-e2e="user-info-follow"]'),
          likes: read('[data-e2e="user-info-like"]'),
          domPosts,
        };
      })()`).catch(() => null)

      const ssr = raw?.renderData ? parseDouyinPayloads([], raw.renderData) : { items: [], profileStats: null }
      const domItems = (raw?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        mediaType: 'video',
        url: p.url,
        likeCount: parseHumanCount(p.likes),
      }))
      return {
        source: raw?.renderData ? 'cdp_ssr' : 'cdp_dom',
        items: dedupeWorks([...ssr.items, ...domItems]),
        profileStats: mergeProfileStats(ssr.profileStats, {
          followerCount: parseHumanCount(raw?.followers),
          followingCount: parseHumanCount(raw?.following),
          totalLikes: parseHumanCount(raw?.likes),
        }),
      }
    },
  })
}
