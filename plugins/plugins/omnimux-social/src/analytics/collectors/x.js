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

export function parseXPayloads(responses = []) {
  const items = []
  let stats = null
  for (const resp of responses) {
    const json = resp?.json
    if (!json) continue
    const users = walkJsonNodes(json, (n) => (
      typeof n.followers_count !== 'undefined' && typeof n.screen_name === 'string'
    ))
    for (const u of users) {
      stats = mergeProfileStats(stats, {
        followerCount: firstFiniteMetric(u.followers_count),
        followingCount: firstFiniteMetric(u.friends_count),
        totalLikes: firstFiniteMetric(u.favourites_count),
        worksCount: firstFiniteMetric(u.statuses_count),
      })
    }

    const tweetNodes = walkJsonNodes(json, (n) => (
      n.legacy && typeof n.legacy.id_str === 'string' && typeof n.legacy.full_text === 'string'
    ))
    for (const node of tweetNodes) {
      const leg = node.legacy
      const id = String(leg.id_str || node.rest_id || '').trim()
      if (!/^\d{5,25}$/.test(id)) continue
      const screen = node.core?.user_results?.result?.legacy?.screen_name || leg.screen_name || ''
      items.push({
        itemId: id,
        title: String(leg.full_text || '').trim(),
        mediaType: leg.extended_entities?.media?.some((m) => m.type === 'video' || m.type === 'animated_gif')
          ? 'video'
          : (leg.extended_entities?.media?.length ? 'image' : 'text'),
        url: screen ? `https://x.com/${screen}/status/${id}` : `https://x.com/i/web/status/${id}`,
        publishedAtMs: normalizeTimestampMs(leg.created_at),
        viewCount: firstFiniteMetric(node.views?.count),
        likeCount: firstFiniteMetric(leg.favorite_count),
        commentCount: firstFiniteMetric(leg.reply_count),
        shareCount: firstFiniteMetric(leg.retweet_count),
        collectCount: firstFiniteMetric(leg.bookmark_count),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createXCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'x',
    urlPatterns: [/\/graphql\/.*UserTweets/i, /\/graphql\/.*UserByScreenName/i, /\/graphql\/.*UserMedia/i],
    resolveTargetUrl(account) {
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://x.com/${uid}` : 'https://x.com/home'
    },
    parseNetworkResponses(responses) {
      return parseXPayloads(responses)
    },
    async extractDomAndSsr({ cdp }) {
      const dom = await cdp.evalMain(`(() => {
        const readNum = (el) => el ? String(el.innerText || el.getAttribute('aria-label') || '').trim() : null;
        const followersLink = document.querySelector('a[href$="/verified_followers"] span, a[href$="/followers"] span');
        const followingLink = document.querySelector('a[href$="/following"] span');
        const domPosts = [];
        for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
          const link = art.querySelector('a[href*="/status/"]');
          const href = link?.getAttribute('href') || '';
          const m = href.match(/\\/status\\/(\\d{5,25})/);
          if (!m) continue;
          const timeEl = art.querySelector('time[datetime]');
          const txtEl = art.querySelector('[data-testid="tweetText"]');
          domPosts.push({
            itemId: m[1],
            title: String(txtEl?.innerText || '').trim().slice(0, 180),
            url: 'https://x.com' + href,
            publishedAt: timeEl?.getAttribute('datetime') || null,
            views: readNum(art.querySelector('a[href*="/analytics"]')),
            likes: readNum(art.querySelector('[data-testid="like"], [data-testid="unlike"]')),
            comments: readNum(art.querySelector('[data-testid="reply"]')),
            shares: readNum(art.querySelector('[data-testid="retweet"], [data-testid="unretweet"]')),
          });
        }
        return {
          followers: readNum(followersLink),
          following: readNum(followingLink),
          domPosts,
        };
      })()`).catch(() => null)

      return {
        source: 'cdp_dom',
        profileStats: {
          followerCount: parseHumanCount(dom?.followers),
          followingCount: parseHumanCount(dom?.following),
        },
        items: (dom?.domPosts || []).map((p) => ({
          itemId: p.itemId,
          title: p.title,
          mediaType: 'text',
          url: p.url,
          publishedAtMs: normalizeTimestampMs(p.publishedAt),
          viewCount: parseHumanCount(p.views),
          likeCount: parseHumanCount(p.likes),
          commentCount: parseHumanCount(p.comments),
          shareCount: parseHumanCount(p.shares),
        })),
      }
    },
  })
}
