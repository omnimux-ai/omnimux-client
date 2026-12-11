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

function pickDouyinUrl(obj) {
  if (typeof obj === 'string') return sanitizeSafeHttpUrl(obj)
  const list = Array.isArray(obj?.url_list) ? obj.url_list : []
  for (const entry of list) {
    const u = sanitizeSafeHttpUrl(entry)
    if (u) return u
  }
  return null
}

function normalizeDurationSec(rawDuration) {
  const num = Number(rawDuration)
  if (!Number.isFinite(num) || num <= 0) return null
  return num > 7200 ? Math.round(num / 1000) : Math.round(num)
}

export function parseDouyinPayloads(responses = [], renderData = null, opts = {}) {
  const items = []
  let stats = null
  const matchedStats = []
  const fallbackStats = []
  const matchedProfiles = []
  const fallbackProfiles = []
  const urlIdMatch = String(opts?.target?.profileUrl || '').match(/\/user\/([^/?#]+)/i)
  const targetKeys = new Set([
    cleanHandleSegment(opts?.target?.externalId || '').toLowerCase(),
    cleanHandleSegment(opts?.target?.handle || '').toLowerCase(),
    urlIdMatch ? cleanHandleSegment(urlIdMatch[1]).toLowerCase() : '',
  ].filter(Boolean))
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (renderData && typeof renderData === 'object') jsonSources.push(renderData)

  for (const json of jsonSources) {
    const userNodes = walkJsonNodes(json, (n) => (
      typeof n.follower_count !== 'undefined' ||
      typeof n.fans_count !== 'undefined' ||
      typeof n.total_favorited !== 'undefined'
    ))
    for (const u of userNodes) {
      const secUid = typeof (u.sec_uid || u.uid) === 'string' ? String(u.sec_uid || u.uid).trim() : null
      const uidRaw = typeof u.uid === 'string' ? u.uid.trim() : null
      const handleRaw = String(u.unique_id || u.short_id || '').trim()
      const isTarget = targetKeys.size > 0 && [secUid, uidRaw, handleRaw]
        .some((candidate) => candidate && targetKeys.has(String(candidate).toLowerCase()))

      const statCandidate = {
        followerCount: firstFiniteMetric(u.follower_count, u.fans_count),
        followingCount: firstFiniteMetric(u.following_count),
        totalLikes: firstFiniteMetric(u.total_favorited, u.favorited_count),
        worksCount: firstFiniteMetric(u.aweme_count, u.item_count),
      }
      if (isTarget) matchedStats.push(statCandidate)
      else fallbackStats.push(statCandidate)

      const profileCandidate = {
        nickname: typeof u.nickname === 'string' ? u.nickname.trim() : null,
        handle: handleRaw || secUid,
        avatarUrl: pickDouyinUrl(u.avatar_larger) || pickDouyinUrl(u.avatar_medium) || pickDouyinUrl(u.avatar_thumb),
        bio: typeof u.signature === 'string' ? u.signature.trim() : null,
        canonicalId: secUid,
        profileUrl: secUid ? `https://www.douyin.com/user/${secUid}` : null,
      }
      if (isTarget) matchedProfiles.push(profileCandidate)
      else fallbackProfiles.push(profileCandidate)
    }

    const workNodes = walkJsonNodes(json, (n) => (
      Boolean((n.aweme_id || n.item_id_plain) && (n.statistics || n.metrics || typeof n.create_time !== 'undefined' || n.desc))
    ))
    for (const w of workNodes) {
      const id = String(w.aweme_id || w.item_id_plain || w.id || '').trim()
      if (!/^\d{6,25}$/.test(id)) continue
      const st = w.statistics || w.metrics || {}
      const text = String(w.desc || w.title || '').trim()
      const images = []
      if (Array.isArray(w.images)) {
        for (const img of w.images) {
          const u = pickDouyinUrl(img) || pickDouyinUrl(img?.url_list ? img : img?.download_url_list)
          if (u) images.push(u)
        }
      }
      const coverUrl = pickDouyinUrl(w.video?.cover)
        || pickDouyinUrl(w.video?.origin_cover)
        || pickDouyinUrl(w.video?.dynamic_cover)
        || images[0]
        || null
      const videoUrl = pickDouyinUrl(w.video?.play_addr)
        || pickDouyinUrl(w.video?.download_addr)
        || null
      const dur = normalizeDurationSec(w.video?.duration)
      const width = Number(w.video?.width)
      const height = Number(w.video?.height)
      const ratio = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? width / height : null
      items.push({
        itemId: id,
        title: text.slice(0, 180),
        text,
        mediaType: images.length > 0 ? 'image' : 'video',
        url: `https://www.douyin.com/video/${id}`,
        coverUrl,
        ...(videoUrl ? { videoUrl } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(dur != null ? { duration: dur } : {}),
        ...(ratio != null ? { ratio } : {}),
        publishedAtMs: normalizeTimestampMs(w.create_time),
        viewCount: firstFiniteMetric(st.play_count, st.view_count),
        likeCount: firstFiniteMetric(st.digg_count, st.like_count),
        commentCount: firstFiniteMetric(st.comment_count),
        shareCount: firstFiniteMetric(st.share_count),
        collectCount: firstFiniteMetric(st.collect_count),
      })
    }
  }
  for (const s of (matchedStats.length > 0 ? matchedStats : fallbackStats)) {
    stats = mergeProfileStats(stats, s)
  }
  const chosenProfiles = matchedProfiles.length > 0 ? matchedProfiles : fallbackProfiles
  return {
    items: dedupeWorks(items),
    profileStats: stats,
    profileInfo: mergeProfileInfo(...chosenProfiles),
  }
}

export function createDouyinCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'douyin',
    urlPatterns: [
      /\/aweme\/v1\/web\/aweme\/post/i,
      /\/aweme\/v1\/web\/user\/profile\/other/i,
      /\/janus\/douyin\/creator/i,
      /\/creator\/item\/list/i,
      /\/user\/profile\/self/i,
    ],
    resolveTargetUrl(_account, _profile, target) {
      if (target) {
        const explicit = sanitizeSafeHttpUrl(target?.profileUrl)
        if (explicit) return explicit
        const extId = cleanHandleSegment(target?.externalId)
        return extId ? `https://www.douyin.com/user/${encodeURIComponent(extId)}` : ''
      }
      return 'https://www.douyin.com/user/self'
    },
    parseNetworkResponses(responses, ctx) {
      return parseDouyinPayloads(responses, null, { target: ctx?.target })
    },
    async extractDomAndSsr({ cdp, target }) {
      const raw = await cdp.evalMain(`(() => {
        let renderData = null;
        try {
          const el = document.querySelector('script#RENDER_DATA');
          if (el && el.textContent) renderData = JSON.parse(decodeURIComponent(el.textContent));
        } catch (err) { void err; }
        const read = (sel) => {
          const el = document.querySelector(sel);
          return el ? String(el.innerText || el.textContent || '').trim() : null;
        };
        const avatarEl = document.querySelector('[data-e2e="user-info"] img, .avatar img');
        const domPosts = [];
        for (const a of document.querySelectorAll('a[href*="/video/"], a[href*="/note/"]')) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/(?:video|note)\\/(\\d{6,25})/);
          if (!m) continue;
          const likesEl = a.querySelector('span[class*="count"], strong');
          const img = a.querySelector('img[src]');
          domPosts.push({
            itemId: m[1],
            title: String(a.getAttribute('title') || img?.getAttribute('alt') || a.innerText || '').trim().slice(0, 180),
            mediaType: href.includes('/note/') ? 'image' : 'video',
            url: href.startsWith('http') ? href : ('https://www.douyin.com' + href),
            coverUrl: img ? img.getAttribute('src') : null,
            likes: likesEl ? String(likesEl.innerText || '').trim() : null,
          });
        }
        return {
          renderData,
          followers: read('[data-e2e="user-info-fans"]'),
          following: read('[data-e2e="user-info-follow"]'),
          likes: read('[data-e2e="user-info-like"]'),
          nickname: read('h1, [data-e2e="user-info-name"]'),
          avatarUrl: avatarEl ? avatarEl.getAttribute('src') : null,
          domPosts,
        };
      })()`).catch(() => null)

      const ssr = raw?.renderData
        ? parseDouyinPayloads([], raw.renderData, { target })
        : { items: [], profileStats: null, profileInfo: null }
      const domItems = (raw?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        text: p.title,
        mediaType: p.mediaType || 'video',
        url: p.url,
        coverUrl: sanitizeSafeHttpUrl(p.coverUrl),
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
        profileInfo: mergeProfileInfo(ssr.profileInfo, {
          nickname: raw?.nickname,
          avatarUrl: raw?.avatarUrl,
        }),
      }
    },
  })
}
