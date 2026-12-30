import {
  cleanHandleSegment,
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileInfo,
  mergeProfileStats,
  normalizeTimestampMs,
  parseHumanCount,
  sanitizeSafeHttpUrl,
  walkJsonNodes,
} from './common.js'

function upgradeXAvatar(url) {
  const safe = sanitizeSafeHttpUrl(url)
  if (!safe) return null
  return safe.replace(/_normal(\.[a-z]+)$/i, '_400x400$1')
}

function pickBestMp4(variants = []) {
  let bestUrl = null
  let bestBitrate = -1
  for (const v of Array.isArray(variants) ? variants : []) {
    const url = sanitizeSafeHttpUrl(v?.url)
    if (!url) continue
    const ct = String(v?.content_type || '').toLowerCase()
    if (ct && !ct.includes('mp4')) continue
    if (!ct && !/\.mp4(?:\?|$)/i.test(url)) continue
    const br = Number(v?.bitrate ?? 0)
    if (br >= bestBitrate) {
      bestBitrate = br
      bestUrl = url
    }
  }
  return bestUrl
}

export function parseXPayloads(responses = [], opts = {}) {
  const items = []
  let stats = null
  const targetHandle = cleanHandleSegment(opts?.target?.handle || opts?.target?.externalId || '').toLowerCase()
  const matchedStats = []
  const fallbackStats = []
  const matchedProfiles = []
  const fallbackProfiles = []

  for (const resp of responses) {
    const json = resp?.json
    if (!json) continue
    const userNodes = walkJsonNodes(json, (n) => (
      (typeof n.followers_count !== 'undefined' && typeof n.screen_name === 'string') ||
      (n.legacy && typeof n.legacy.screen_name === 'string' && typeof n.legacy.followers_count !== 'undefined')
    ))
    for (const raw of userNodes) {
      const u = raw.legacy && typeof raw.legacy === 'object' ? raw.legacy : raw
      const screen = cleanHandleSegment(u.screen_name || '')
      const isTarget = Boolean(targetHandle && screen && screen.toLowerCase() === targetHandle)
      const statCandidate = {
        followerCount: firstFiniteMetric(u.followers_count),
        followingCount: firstFiniteMetric(u.friends_count),
        totalLikes: firstFiniteMetric(u.favourites_count),
        worksCount: firstFiniteMetric(u.statuses_count),
      }
      if (isTarget) matchedStats.push(statCandidate)
      else fallbackStats.push(statCandidate)

      const infoCandidate = {
        nickname: typeof u.name === 'string' ? u.name.trim() : null,
        handle: screen ? `@${screen}` : null,
        avatarUrl: upgradeXAvatar(u.profile_image_url_https || u.profile_image_url),
        bio: typeof u.description === 'string' ? u.description.trim() : null,
        canonicalId: typeof (raw.rest_id || u.id_str) === 'string' ? String(raw.rest_id || u.id_str).trim() : null,
        profileUrl: screen ? `https://x.com/${screen}` : null,
      }
      if (isTarget) matchedProfiles.push(infoCandidate)
      else fallbackProfiles.push(infoCandidate)
    }

    const tweetNodes = walkJsonNodes(json, (n) => (
      n.legacy && typeof n.legacy.id_str === 'string' && typeof n.legacy.full_text === 'string'
    ))
    for (const node of tweetNodes) {
      const leg = node.legacy
      const id = String(leg.id_str || node.rest_id || '').trim()
      if (!/^\d{5,25}$/.test(id)) continue
      const screen = node.core?.user_results?.result?.legacy?.screen_name || leg.screen_name || targetHandle || ''
      const noteText = node.note_tweet?.note_tweet_results?.result?.text
      const fullText = String(typeof noteText === 'string' && noteText.trim() ? noteText : (leg.full_text || '')).trim()
      const mediaList = Array.isArray(leg.extended_entities?.media)
        ? leg.extended_entities.media
        : (Array.isArray(leg.entities?.media) ? leg.entities.media : [])
      const images = []
      let coverUrl = null
      let videoUrl = null
      let duration = null
      let ratio = null
      let hasVideo = false
      for (const m of mediaList) {
        const thumb = sanitizeSafeHttpUrl(m?.media_url_https || m?.media_url)
        if (thumb) {
          if (!coverUrl) coverUrl = thumb
          if (m?.type === 'photo') images.push(thumb)
        }
        if (m?.type === 'video' || m?.type === 'animated_gif') {
          hasVideo = true
          if (!videoUrl) videoUrl = pickBestMp4(m?.video_info?.variants)
          const durMs = Number(m?.video_info?.duration_millis)
          if (duration == null && Number.isFinite(durMs) && durMs > 0) {
            duration = Math.round(durMs / 1000)
          }
        }
        if (ratio == null) {
          const w = Number(m?.original_info?.width)
          const h = Number(m?.original_info?.height)
          if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) ratio = w / h
        }
      }
      items.push({
        itemId: id,
        title: fullText,
        text: fullText,
        mediaType: hasVideo ? 'video' : (mediaList.length > 0 ? 'image' : 'text'),
        url: screen ? `https://x.com/${screen}/status/${id}` : `https://x.com/i/web/status/${id}`,
        coverUrl,
        ...(videoUrl ? { videoUrl } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(duration != null ? { duration } : {}),
        ...(ratio != null ? { ratio } : {}),
        publishedAtMs: normalizeTimestampMs(leg.created_at),
        viewCount: firstFiniteMetric(node.views?.count),
        likeCount: firstFiniteMetric(leg.favorite_count),
        commentCount: firstFiniteMetric(leg.reply_count),
        shareCount: firstFiniteMetric(leg.retweet_count),
        collectCount: firstFiniteMetric(leg.bookmark_count),
      })
    }
  }

  for (const s of (matchedStats.length > 0 ? matchedStats : fallbackStats)) {
    stats = mergeProfileStats(stats, s)
  }
  const profileInfo = mergeProfileInfo(...(matchedProfiles.length > 0 ? matchedProfiles : fallbackProfiles))
  return { items: dedupeWorks(items), profileStats: stats, profileInfo }
}

export function createXCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'x',
    urlPatterns: [
      /\/graphql\/.*UserTweets/i,
      /\/graphql\/.*UserTweetsAndReplies/i,
      /\/graphql\/.*UserByScreenName/i,
      /\/graphql\/.*UserMedia/i,
    ],
    resolveTargetUrl(account, _profile, target) {
      if (target) {
        const explicit = sanitizeSafeHttpUrl(target?.profileUrl)
        if (explicit) {
          const parsed = new URL(explicit)
          const match = /^\/@+([A-Za-z0-9._-]+)\/?$/.exec(parsed.pathname)
          if (match) {
            parsed.pathname = `/${match[1]}`
            return parsed.toString()
          }
          return explicit
        }
        const uid = cleanHandleSegment(target?.handle || target?.externalId)
        return uid ? `https://x.com/${encodeURIComponent(uid)}` : ''
      }
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://x.com/${encodeURIComponent(uid)}` : 'https://x.com/home'
    },
    parseNetworkResponses(responses, ctx) {
      return parseXPayloads(responses, { target: ctx?.target })
    },
    async extractDomAndSsr({ cdp, target }) {
      const dom = await cdp.evalMain(`(() => {
        const readNum = (el) => el ? String(el.innerText || el.getAttribute('aria-label') || '').trim() : null;
        const followersLink = document.querySelector('a[href$="/verified_followers"] span, a[href$="/followers"] span');
        const followingLink = document.querySelector('a[href$="/following"] span');
        const nameBlock = document.querySelector('[data-testid="UserName"]');
        const bioEl = document.querySelector('[data-testid="UserDescription"]');
        const avatarEl = document.querySelector('[data-testid^="UserAvatar-Container"] img, a[href$="/photo"] img');
        const domPosts = [];
        for (const art of document.querySelectorAll('article[data-testid="tweet"]')) {
          const link = art.querySelector('a[href*="/status/"]');
          const href = link?.getAttribute('href') || '';
          const m = href.match(/\\/status\\/(\\d{5,25})/);
          if (!m) continue;
          const timeEl = art.querySelector('time[datetime]');
          const txtEl = art.querySelector('[data-testid="tweetText"]');
          const photoImg = art.querySelector('[data-testid="tweetPhoto"] img[src]');
          const videoEl = art.querySelector('video[poster]');
          domPosts.push({
            itemId: m[1],
            title: String(txtEl?.innerText || '').trim().slice(0, 500),
            url: 'https://x.com' + href,
            mediaType: videoEl ? 'video' : (photoImg ? 'image' : 'text'),
            coverUrl: videoEl?.getAttribute('poster') || photoImg?.getAttribute('src') || null,
            publishedAt: timeEl?.getAttribute('datetime') || null,
            views: readNum(art.querySelector('a[href*="/analytics"]')),
            likes: readNum(art.querySelector('[data-testid="like"], [data-testid="unlike"]')),
            comments: readNum(art.querySelector('[data-testid="reply"]')),
            shares: readNum(art.querySelector('[data-testid="retweet"], [data-testid="unretweet"]')),
          });
        }
        const nameLines = nameBlock ? String(nameBlock.innerText || '').split('\\n').map((s) => s.trim()).filter(Boolean) : [];
        return {
          followers: readNum(followersLink),
          following: readNum(followingLink),
          nickname: nameLines[0] || null,
          handle: nameLines.find((s) => s.startsWith('@')) || null,
          bio: bioEl ? String(bioEl.innerText || '').trim() : null,
          avatarUrl: avatarEl ? avatarEl.getAttribute('src') : null,
          domPosts,
        };
      })()`).catch(() => null)

      const fallbackHandle = cleanHandleSegment(target?.handle || target?.externalId || '')
      return {
        source: 'cdp_dom',
        profileStats: {
          followerCount: parseHumanCount(dom?.followers),
          followingCount: parseHumanCount(dom?.following),
        },
        profileInfo: {
          nickname: dom?.nickname || null,
          handle: dom?.handle || (fallbackHandle ? `@${fallbackHandle}` : null),
          avatarUrl: upgradeXAvatar(dom?.avatarUrl),
          bio: dom?.bio || null,
        },
        items: (dom?.domPosts || []).map((p) => ({
          itemId: p.itemId,
          title: p.title,
          text: p.title,
          mediaType: p.mediaType || 'text',
          url: p.url,
          coverUrl: sanitizeSafeHttpUrl(p.coverUrl),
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
