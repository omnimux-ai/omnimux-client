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

function pickXhsInteractions(interactions) {
  if (!Array.isArray(interactions)) return {}
  const out = {}
  for (const entry of interactions) {
    const type = String(entry?.type || '').toLowerCase()
    if (type === 'fans') out.followerCount = entry.count
    else if (type === 'follows') out.followingCount = entry.count
    else if (type === 'interaction') out.totalLikes = entry.count
  }
  return out
}

export function parseXhsPayloads(responses = [], initialState = null, opts = {}) {
  const items = []
  let stats = null
  const matchedStats = []
  const fallbackStats = []
  const matchedProfiles = []
  const fallbackProfiles = []
  const urlIdMatch = String(opts?.target?.profileUrl || '').match(/\/user\/profile\/([^/?#]+)/i)
  const targetKeys = new Set([
    cleanHandleSegment(opts?.target?.externalId || '').toLowerCase(),
    cleanHandleSegment(opts?.target?.handle || '').toLowerCase(),
    urlIdMatch ? cleanHandleSegment(urlIdMatch[1]).toLowerCase() : '',
  ].filter(Boolean))
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (initialState && typeof initialState === 'object') jsonSources.push(initialState)

  for (const json of jsonSources) {
    const profileNodes = walkJsonNodes(json, (n) => (
      typeof n.fans !== 'undefined' ||
      typeof n.fans_count !== 'undefined' ||
      typeof n.note_num !== 'undefined' ||
      Boolean(n.basicInfo && typeof n.basicInfo === 'object') ||
      Array.isArray(n.interactions)
    ))
    for (const p of profileNodes) {
      const basic = p.basicInfo && typeof p.basicInfo === 'object' ? p.basicInfo : p
      const interCounts = pickXhsInteractions(p.interactions)
      const redId = typeof (basic.redId || basic.red_id) === 'string' ? String(basic.redId || basic.red_id).trim() : null
      const uid = typeof (p.user_id || p.userid || basic.userId || basic.uid) === 'string'
        ? String(p.user_id || p.userid || basic.userId || basic.uid).trim()
        : null
      const isTarget = targetKeys.size > 0 && [uid, redId]
        .some((candidate) => candidate && targetKeys.has(String(candidate).toLowerCase()))

      const statCandidate = {
        followerCount: firstFiniteMetric(p.fans, p.fans_count, p.followerCount, interCounts.followerCount),
        followingCount: firstFiniteMetric(p.follows, p.followingCount, interCounts.followingCount),
        totalLikes: firstFiniteMetric(p.liked, p.interaction, interCounts.totalLikes),
        worksCount: firstFiniteMetric(p.note_num, p.notes_count),
      }
      if (isTarget) matchedStats.push(statCandidate)
      else fallbackStats.push(statCandidate)

      const nickname = typeof basic.nickname === 'string' ? basic.nickname.trim() : null
      const avatarUrl = sanitizeSafeHttpUrl(basic.imageb || basic.images || basic.avatar)
      const bio = typeof basic.desc === 'string' ? basic.desc.trim() : null
      if (nickname || avatarUrl || bio || redId || uid) {
        const profileCandidate = {
          nickname,
          handle: redId || uid,
          avatarUrl,
          bio,
          canonicalId: uid,
          profileUrl: uid ? `https://www.xiaohongshu.com/user/profile/${uid}` : null,
        }
        if (isTarget) matchedProfiles.push(profileCandidate)
        else fallbackProfiles.push(profileCandidate)
      }
    }

    const noteNodes = walkJsonNodes(json, (n) => (
      Boolean(
        (n.note_id || n.id || n.noteCard?.noteId) &&
        (
          typeof n.likes !== 'undefined' ||
          typeof n.liked_count !== 'undefined' ||
          typeof n.view_count !== 'undefined' ||
          typeof n.display_title === 'string' ||
          Boolean(n.noteCard?.displayTitle)
        )
      )
    ))
    for (const raw of noteNodes) {
      const n = raw.noteCard && typeof raw.noteCard === 'object' ? { ...raw.noteCard, id: raw.id || raw.noteCard.noteId, xsecToken: raw.xsecToken || raw.noteCard.xsecToken } : raw
      const id = String(n.note_id || n.noteId || n.id || '').trim()
      if (!/^[a-f0-9]{16,32}$/i.test(id)) continue
      const inter = n.interact_info || n.interactInfo || n
      const title = String(n.display_title || n.displayTitle || n.title || n.desc || '').trim()
      const text = String(n.desc || n.title || n.display_title || n.displayTitle || '').trim()
      const coverUrl = sanitizeSafeHttpUrl(n.cover?.urlDefault || n.cover?.url_default)
        || sanitizeSafeHttpUrl(n.cover?.urlPre || n.cover?.url_pre)
        || sanitizeSafeHttpUrl(n.cover?.url)
        || sanitizeSafeHttpUrl(n.images_list?.[0]?.url || n.images_list?.[0]?.url_default)
        || sanitizeSafeHttpUrl(n.imageList?.[0]?.urlDefault || n.imageList?.[0]?.url)
        || null
      const images = []
      for (const entry of [
        ...(Array.isArray(n.images_list) ? n.images_list : []),
        ...(Array.isArray(n.image_list) ? n.image_list : []),
        ...(Array.isArray(n.imageList) ? n.imageList : []),
      ]) {
        const u = sanitizeSafeHttpUrl(entry?.urlDefault || entry?.url_default || entry?.url)
        if (u) images.push(u)
      }
      const xsec = typeof (n.xsecToken || n.xsec_token) === 'string' ? String(n.xsecToken || n.xsec_token).trim() : ''
      const noteUrl = xsec
        ? `https://www.xiaohongshu.com/explore/${id}?xsec_token=${encodeURIComponent(xsec)}`
        : `https://www.xiaohongshu.com/explore/${id}`
      const w = Number(n.cover?.width)
      const h = Number(n.cover?.height)
      const ratio = Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w / h : null
      items.push({
        itemId: id,
        title: title.slice(0, 180),
        text,
        mediaType: n.type === 'video' ? 'video' : 'image',
        url: noteUrl,
        coverUrl,
        ...(images.length > 0 ? { images } : {}),
        ...(ratio != null ? { ratio } : {}),
        publishedAtMs: normalizeTimestampMs(n.time ?? n.create_time ?? n.publish_time),
        viewCount: firstFiniteMetric(inter.view_count, n.view_count),
        likeCount: firstFiniteMetric(inter.liked_count, inter.likedCount, inter.likes, n.likes),
        commentCount: firstFiniteMetric(inter.comment_count, inter.comments_count, n.comments_count),
        collectCount: firstFiniteMetric(inter.collected_count, n.collect_count),
        shareCount: firstFiniteMetric(inter.share_count, n.shared_count),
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

export function createXhsCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'xhs',
    urlPatterns: [
      /\/web_api\/sns\/v\d\/creator\/note/i,
      /\/api\/sns\/web\/v1\/user_posted/i,
      /\/api\/sns\/web\/v1\/user\/otherinfo/i,
      /\/api\/sns\/web\/v2\/note/i,
      /\/user\/selfinfo/i,
      /\/creator\/data/i,
    ],
    resolveTargetUrl(_account, _profile, target) {
      if (target) {
        const explicit = sanitizeSafeHttpUrl(target?.profileUrl)
        if (explicit) return explicit
        const extId = cleanHandleSegment(target?.externalId)
        return extId ? `https://www.xiaohongshu.com/user/profile/${encodeURIComponent(extId)}` : ''
      }
      return 'https://creator.xiaohongshu.com/new/note-manager'
    },
    parseNetworkResponses(responses, ctx) {
      return parseXhsPayloads(responses, null, { target: ctx?.target })
    },
    async extractDomAndSsr({ cdp, target }) {
      const dom = await cdp.evalMain(`(() => {
        let initialState = null;
        try {
          if (window.__INITIAL_STATE__) {
            initialState = JSON.parse(JSON.stringify(window.__INITIAL_STATE__));
          }
        } catch (err) { void err; }
        const domPosts = [];
        for (const row of document.querySelectorAll('.note-item, section.note-item, [data-note-id]')) {
          const link = row.querySelector('a[href*="/explore/"], a[href*="/discovery/item/"]');
          const href = link?.getAttribute('href') || '';
          const hrefMatch = href.match(/\\/(?:explore|discovery\\/item)\\/([a-f0-9]{16,32})/i);
          const id = row.getAttribute('data-note-id') || (hrefMatch ? hrefMatch[1] : '');
          if (!id) continue;
          const title = row.querySelector('.title, .note-title, a.title span')?.innerText || '';
          const img = row.querySelector('img[src]');
          const nums = [...row.querySelectorAll('.count, .metric-value, .like-wrapper .count, span')].map((el) => (el.innerText || '').trim());
          domPosts.push({
            itemId: id,
            title: String(title).trim(),
            url: href ? (href.startsWith('http') ? href : ('https://www.xiaohongshu.com' + href)) : ('https://www.xiaohongshu.com/explore/' + id),
            coverUrl: img ? img.getAttribute('src') : null,
            nums,
          });
        }
        const fansText = document.body ? (document.body.innerText || '').match(/(\\d+(?:\\.\\d+)?[wWkKmM万亿]?)\\s*粉丝/)?.[1] : null;
        const nickname = document.querySelector('.user-name, .user-nickname')?.innerText?.trim() || null;
        const bio = document.querySelector('.user-desc')?.innerText?.trim() || null;
        const avatarUrl = document.querySelector('.avatar-wrapper img, .user-image img')?.getAttribute('src') || null;
        return { initialState, fansText, nickname, bio, avatarUrl, domPosts };
      })()`).catch(() => null)

      const ssr = dom?.initialState
        ? parseXhsPayloads([], dom.initialState, { target })
        : { items: [], profileStats: null, profileInfo: null }
      const domItems = (dom?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        text: p.title,
        mediaType: 'image',
        url: sanitizeSafeHttpUrl(p.url) || `https://www.xiaohongshu.com/explore/${p.itemId}`,
        coverUrl: sanitizeSafeHttpUrl(p.coverUrl),
        viewCount: parseHumanCount(p.nums?.[0]),
        likeCount: parseHumanCount(p.nums?.[1]),
      }))
      const extId = String(target?.externalId || '').trim()
      return {
        source: dom?.initialState ? 'cdp_ssr' : 'cdp_dom',
        items: dedupeWorks([...ssr.items, ...domItems]),
        profileStats: mergeProfileStats(ssr.profileStats, {
          followerCount: parseHumanCount(dom?.fansText),
        }),
        profileInfo: mergeProfileInfo(ssr.profileInfo, {
          nickname: dom?.nickname,
          bio: dom?.bio,
          avatarUrl: dom?.avatarUrl,
          canonicalId: extId || null,
        }),
      }
    },
  })
}
