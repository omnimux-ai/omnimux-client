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

export function parseFacebookPayloads(responses = []) {
  const items = []
  let stats = null
  for (const resp of responses) {
    const json = resp?.json
    if (!json) continue
    const profileNodes = walkJsonNodes(json, (n) => (
      typeof n.followers_count !== 'undefined' || typeof n.profile_follower_count !== 'undefined'
    ))
    for (const p of profileNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(p.followers_count, p.profile_follower_count),
      })
    }
    const postNodes = walkJsonNodes(json, (n) => Boolean((n.post_id || n.story_id) && (n.feedback || n.comet_sections || typeof n.creation_time !== 'undefined')))
    for (const p of postNodes) {
      const id = String(p.post_id || p.story_id || p.id || '').trim()
      if (!id) continue
      const fb = p.feedback || {}
      items.push({
        itemId: id,
        title: String(p.message?.text || p.title || '').trim().slice(0, 180),
        mediaType: p.is_video ? 'video' : 'text',
        url: p.permalink_url || `https://www.facebook.com/${id}`,
        publishedAtMs: normalizeTimestampMs(p.creation_time),
        viewCount: firstFiniteMetric(fb.video_view_count, p.video_view_count),
        likeCount: firstFiniteMetric(fb.reaction_count?.count, fb.reactors?.count),
        commentCount: firstFiniteMetric(fb.comment_rendering_instance?.comments?.total_count, fb.comments?.total_count),
        shareCount: firstFiniteMetric(fb.share_count?.count, fb.reshares?.count),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createFacebookCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'facebook',
    urlPatterns: [/\/api\/graphql/i],
    resolveTargetUrl(account) {
      const uid = cleanHandleSegment(account?.handle)
      return uid && !uid.includes('@') ? `https://www.facebook.com/${uid}` : 'https://www.facebook.com/me'
    },
    parseNetworkResponses(responses) {
      return parseFacebookPayloads(responses)
    },
    async extractDomAndSsr({ cdp }) {
      const dom = await cdp.evalMain(`(() => {
        const followersEl = document.querySelector('a[href*="/followers"] strong, a[href*="/followers"]');
        const domPosts = [];
        let idx = 0;
        for (const art of document.querySelectorAll('[role="article"]')) {
          const link = art.querySelector('a[href*="/posts/"], a[href*="/videos/"], a[href*="/reel/"]');
          const href = link?.getAttribute('href') || '';
          const m = href.match(/(?:posts|videos|reel)\\/([A-Za-z0-9._-]+)/);
          const id = m?.[1] || ('fb_dom_' + (++idx));
          const msg = art.querySelector('[data-ad-preview="message"], [dir="auto"]');
          domPosts.push({
            itemId: id,
            title: String(msg?.innerText || '').trim().slice(0, 160),
            url: href ? (href.startsWith('http') ? href : ('https://www.facebook.com' + href)) : null,
          });
          if (domPosts.length >= 25) break;
        }
        return { followers: followersEl ? String(followersEl.innerText || '').trim() : null, domPosts };
      })()`).catch(() => null)
      return {
        source: 'cdp_dom',
        profileStats: { followerCount: parseHumanCount(dom?.followers) },
        items: dom?.domPosts || [],
      }
    },
  })
}
