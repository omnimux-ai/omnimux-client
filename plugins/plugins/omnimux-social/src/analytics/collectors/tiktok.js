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

export function parseTikTokPayloads(responses = [], ssrData = null) {
  const items = []
  let stats = null
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (ssrData && typeof ssrData === 'object') jsonSources.push(ssrData)

  for (const json of jsonSources) {
    const authorStatsNodes = walkJsonNodes(json, (n) => (
      typeof n.followerCount !== 'undefined' || typeof n.fans !== 'undefined' || typeof n.heartCount !== 'undefined'
    ))
    for (const st of authorStatsNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(st.followerCount, st.fans),
        followingCount: firstFiniteMetric(st.followingCount, st.following),
        totalLikes: firstFiniteMetric(st.heartCount, st.heart, st.totalFavorited),
        worksCount: firstFiniteMetric(st.videoCount, st.awemeCount),
      })
    }

    const postNodes = walkJsonNodes(json, (n) => (
      (n.id || n.aweme_id || n.itemId) && (n.stats || n.statistics || typeof n.createTime !== 'undefined' || n.video)
    ))
    for (const raw of postNodes) {
      const id = String(raw.id || raw.aweme_id || raw.itemId || '').trim()
      if (!/^\d{6,25}$/.test(id)) continue
      const st = raw.stats || raw.statistics || {}
      const authorUid = cleanHandleSegment(raw.author?.uniqueId || raw.author?.unique_id || '')
      items.push({
        itemId: id,
        title: String(raw.desc || raw.title || '').trim(),
        mediaType: raw.imagePost ? 'image' : 'video',
        url: authorUid ? `https://www.tiktok.com/@${authorUid}/video/${id}` : null,
        coverUrl: raw.video?.cover || raw.video?.originCover || null,
        publishedAtMs: normalizeTimestampMs(raw.createTime ?? raw.create_time),
        viewCount: firstFiniteMetric(st.playCount, st.play_count),
        likeCount: firstFiniteMetric(st.diggCount, st.digg_count, st.likeCount),
        commentCount: firstFiniteMetric(st.commentCount, st.comment_count),
        shareCount: firstFiniteMetric(st.shareCount, st.share_count),
        collectCount: firstFiniteMetric(st.collectCount, st.collect_count),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createTikTokCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'tiktok',
    urlPatterns: [/\/api\/post\/item_list/i, /\/api\/user\/detail/i, /\/tiktok\/v1\/post/i, /item_list/i],
    resolveTargetUrl(account) {
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://www.tiktok.com/@${uid}` : 'https://www.tiktok.com/tiktokstudio/content'
    },
    parseNetworkResponses(responses) {
      return parseTikTokPayloads(responses, null)
    },
    async extractDomAndSsr({ cdp }) {
      const raw = await cdp.evalMain(`(() => {
        let rehydration = null;
        try {
          const el = document.querySelector('script#__UNIVERSAL_DATA_FOR_REHYDRATION__');
          if (el && el.textContent) rehydration = JSON.parse(el.textContent);
        } catch {}
        const readCount = (sel) => {
          const el = document.querySelector(sel);
          return el ? String(el.innerText || el.textContent || '').trim() : null;
        };
        const domPosts = [];
        for (const a of document.querySelectorAll('a[href*="/video/"]')) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/video\\/(\\d{6,25})/);
          if (!m) continue;
          const card = a.closest('[data-e2e="user-post-item"], div') || a;
          const viewsEl = card.querySelector('[data-e2e="video-views"], strong');
          domPosts.push({
            itemId: m[1],
            title: String(a.getAttribute('title') || card.innerText || '').trim().slice(0, 160),
            url: href.startsWith('http') ? href : ('https://www.tiktok.com' + href),
            views: viewsEl ? String(viewsEl.innerText || '').trim() : null,
          });
        }
        return {
          rehydration,
          domFollowers: readCount('[data-e2e="followers-count"]'),
          domFollowing: readCount('[data-e2e="following-count"]'),
          domLikes: readCount('[data-e2e="likes-count"]'),
          domPosts,
        };
      })()`).catch(() => null)

      const ssrParsed = raw?.rehydration ? parseTikTokPayloads([], raw.rehydration) : { items: [], profileStats: null }
      const domItems = (raw?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        mediaType: 'video',
        url: p.url,
        viewCount: parseHumanCount(p.views),
      }))
      return {
        source: raw?.rehydration ? 'cdp_ssr' : 'cdp_dom',
        items: dedupeWorks([...ssrParsed.items, ...domItems]),
        profileStats: mergeProfileStats(ssrParsed.profileStats, {
          followerCount: raw?.domFollowers,
          followingCount: raw?.domFollowing,
          totalLikes: raw?.domLikes,
        }),
      }
    },
  })
}
