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

function pickUrlListFirst(val) {
  if (typeof val === 'string') return sanitizeSafeHttpUrl(val)
  const list = Array.isArray(val?.url_list) ? val.url_list : (Array.isArray(val?.urlList) ? val.urlList : [])
  for (const entry of list) {
    const u = sanitizeSafeHttpUrl(typeof entry === 'string' ? entry : entry?.url)
    if (u) return u
  }
  return null
}

function normalizeDurationSec(rawDuration) {
  const num = Number(rawDuration)
  if (!Number.isFinite(num) || num <= 0) return null
  return num > 7200 ? Math.round(num / 1000) : Math.round(num)
}

export function parseTikTokPayloads(responses = [], ssrData = null, opts = {}) {
  const items = []
  let stats = null
  let profileInfo = null
  const targetHandle = cleanHandleSegment(opts?.target?.handle || opts?.target?.externalId || '').toLowerCase()
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (ssrData && typeof ssrData === 'object') jsonSources.push(ssrData)

  const fallbackStats = []
  const matchedStats = []
  const fallbackProfiles = []
  const matchedProfiles = []

  for (const json of jsonSources) {
    const userInfoNodes = walkJsonNodes(json, (n) => (
      (n.user && typeof n.user === 'object' && n.stats && typeof n.stats === 'object') ||
      typeof n.followerCount !== 'undefined' ||
      typeof n.fans !== 'undefined' ||
      typeof n.heartCount !== 'undefined'
    ))
    for (const st of userInfoNodes) {
      const userObj = st.user && typeof st.user === 'object' ? st.user : st
      const statObj = st.stats && typeof st.stats === 'object' ? st.stats : st
      const uid = cleanHandleSegment(userObj.uniqueId || userObj.unique_id || '')
      const isTarget = Boolean(targetHandle && uid && uid.toLowerCase() === targetHandle)

      const statCandidate = {
        followerCount: firstFiniteMetric(statObj.followerCount, statObj.fans, st.followerCount, st.fans),
        followingCount: firstFiniteMetric(statObj.followingCount, statObj.following, st.followingCount),
        totalLikes: firstFiniteMetric(statObj.heartCount, statObj.heart, statObj.totalFavorited, st.heartCount),
        worksCount: firstFiniteMetric(statObj.videoCount, statObj.awemeCount, st.videoCount),
      }
      if (isTarget) matchedStats.push(statCandidate)
      else fallbackStats.push(statCandidate)

      const avatar = sanitizeSafeHttpUrl(userObj.avatarLarger)
        || sanitizeSafeHttpUrl(userObj.avatarMedium)
        || sanitizeSafeHttpUrl(userObj.avatarThumb)
        || pickUrlListFirst(userObj.avatar_larger)
      const infoCandidate = {
        nickname: typeof userObj.nickname === 'string' ? userObj.nickname.trim() : null,
        handle: uid ? `@${uid}` : null,
        avatarUrl: avatar,
        bio: typeof userObj.signature === 'string' ? userObj.signature.trim() : null,
        canonicalId: typeof (userObj.secUid || userObj.id) === 'string' ? String(userObj.secUid || userObj.id).trim() : null,
        profileUrl: uid ? `https://www.tiktok.com/@${uid}` : null,
      }
      if (infoCandidate.nickname || infoCandidate.avatarUrl || infoCandidate.bio || infoCandidate.handle) {
        if (isTarget) matchedProfiles.push(infoCandidate)
        else fallbackProfiles.push(infoCandidate)
      }
    }

    const postNodes = walkJsonNodes(json, (n) => (
      (n.id || n.aweme_id || n.itemId) && (n.stats || n.statistics || typeof n.createTime !== 'undefined' || n.video)
    ))
    for (const raw of postNodes) {
      const id = String(raw.id || raw.aweme_id || raw.itemId || '').trim()
      if (!/^\d{6,25}$/.test(id)) continue
      const st = raw.stats || raw.statistics || {}
      const authorUid = cleanHandleSegment(raw.author?.uniqueId || raw.author?.unique_id || '') || targetHandle
      const text = String(raw.desc || raw.imagePost?.title || raw.image_post_info?.title || raw.title || '').trim()
      const imageEntries = [
        ...(Array.isArray(raw.imagePost?.images) ? raw.imagePost.images : []),
        ...(Array.isArray(raw.image_post_info?.images) ? raw.image_post_info.images : []),
      ]
      const images = []
      for (const img of imageEntries) {
        const u = pickUrlListFirst(img?.displayImage || img?.display_image || img?.imageURL || img)
        if (u) images.push(u)
      }
      const coverUrl = pickUrlListFirst(raw.video?.originCover)
        || pickUrlListFirst(raw.video?.origin_cover)
        || pickUrlListFirst(raw.video?.cover)
        || pickUrlListFirst(raw.video?.dynamicCover)
        || images[0]
        || null
      const videoUrl = pickUrlListFirst(raw.video?.playAddr)
        || pickUrlListFirst(raw.video?.play_addr)
        || pickUrlListFirst(raw.video?.downloadAddr)
        || pickUrlListFirst(raw.video?.download_addr)
        || null
      const width = Number(raw.video?.width)
      const height = Number(raw.video?.height)
      const ratio = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width / height : null
      items.push({
        itemId: id,
        title: text,
        text,
        mediaType: images.length > 0 || raw.imagePost ? 'image' : 'video',
        url: authorUid ? `https://www.tiktok.com/@${authorUid}/video/${id}` : null,
        coverUrl,
        ...(videoUrl ? { videoUrl } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(normalizeDurationSec(raw.video?.duration) != null ? { duration: normalizeDurationSec(raw.video?.duration) } : {}),
        ...(ratio != null ? { ratio } : {}),
        publishedAtMs: normalizeTimestampMs(raw.createTime ?? raw.create_time),
        viewCount: firstFiniteMetric(st.playCount, st.play_count),
        likeCount: firstFiniteMetric(st.diggCount, st.digg_count, st.likeCount),
        commentCount: firstFiniteMetric(st.commentCount, st.comment_count),
        shareCount: firstFiniteMetric(st.shareCount, st.share_count),
        collectCount: firstFiniteMetric(st.collectCount, st.collect_count),
      })
    }
  }

  for (const s of (matchedStats.length > 0 ? matchedStats : fallbackStats)) {
    stats = mergeProfileStats(stats, s)
  }
  profileInfo = mergeProfileInfo(...(matchedProfiles.length > 0 ? matchedProfiles : fallbackProfiles))
  return { items: dedupeWorks(items), profileStats: stats, profileInfo }
}

export function createTikTokCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'tiktok',
    urlPatterns: [/\/api\/post\/item_list/i, /\/api\/user\/detail/i, /\/tiktok\/v1\/post/i, /item_list/i],
    resolveTargetUrl(account, _profile, target) {
      if (target) {
        const explicit = sanitizeSafeHttpUrl(target?.profileUrl)
        if (explicit) return explicit
        const uid = cleanHandleSegment(target?.handle || target?.externalId)
        return uid ? `https://www.tiktok.com/@${encodeURIComponent(uid)}` : ''
      }
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://www.tiktok.com/@${encodeURIComponent(uid)}` : 'https://www.tiktok.com/tiktokstudio/content'
    },
    parseNetworkResponses(responses, ctx) {
      return parseTikTokPayloads(responses, null, { target: ctx?.target })
    },
    async extractDomAndSsr({ cdp, target }) {
      const raw = await cdp.evalMain(`(() => {
        let rehydration = null;
        try {
          const el = document.querySelector('script#__UNIVERSAL_DATA_FOR_REHYDRATION__');
          if (el && el.textContent) rehydration = JSON.parse(el.textContent);
        } catch (err) { void err; }
        const readText = (sel) => {
          const el = document.querySelector(sel);
          return el ? String(el.innerText || el.textContent || '').trim() : null;
        };
        const avatarImg = document.querySelector('[data-e2e="user-avatar"] img, img[class*="ImgAvatar"]');
        const domPosts = [];
        for (const a of document.querySelectorAll('a[href*="/video/"], a[href*="/photo/"]')) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/(?:video|photo)\\/(\\d{6,25})/);
          if (!m) continue;
          const card = a.closest('[data-e2e="user-post-item"], div') || a;
          const viewsEl = card.querySelector('[data-e2e="video-views"], strong');
          const img = card.querySelector('img[src]');
          domPosts.push({
            itemId: m[1],
            title: String(a.getAttribute('title') || img?.getAttribute('alt') || card.innerText || '').trim().slice(0, 220),
            mediaType: href.includes('/photo/') ? 'image' : 'video',
            url: href.startsWith('http') ? href : ('https://www.tiktok.com' + href),
            coverUrl: img ? img.getAttribute('src') : null,
            views: viewsEl ? String(viewsEl.innerText || '').trim() : null,
          });
        }
        return {
          rehydration,
          domFollowers: readText('[data-e2e="followers-count"]'),
          domFollowing: readText('[data-e2e="following-count"]'),
          domLikes: readText('[data-e2e="likes-count"]'),
          domNickname: readText('[data-e2e="user-subtitle"], h2[data-e2e="user-subtitle"], h1[data-e2e="user-title"]'),
          domHandle: readText('[data-e2e="user-title"]'),
          domBio: readText('[data-e2e="user-bio"]'),
          domAvatar: avatarImg ? avatarImg.getAttribute('src') : null,
          domPosts,
        };
      })()`).catch(() => null)

      const ssrParsed = raw?.rehydration
        ? parseTikTokPayloads([], raw.rehydration, { target })
        : { items: [], profileStats: null, profileInfo: null }
      const domItems = (raw?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        text: p.title,
        mediaType: p.mediaType || 'video',
        url: p.url,
        coverUrl: sanitizeSafeHttpUrl(p.coverUrl),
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
        profileInfo: mergeProfileInfo(ssrParsed.profileInfo, {
          nickname: raw?.domNickname || raw?.domHandle,
          handle: raw?.domHandle ? `@${cleanHandleSegment(raw.domHandle)}` : null,
          avatarUrl: raw?.domAvatar,
          bio: raw?.domBio,
        }),
      }
    },
  })
}
