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

export function parseInstagramPayloads(responses = [], opts = {}) {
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
    const userNodes = walkJsonNodes(json, (n) => Boolean(n.edge_followed_by || typeof n.follower_count !== 'undefined'))
    for (const u of userNodes) {
      const uname = cleanHandleSegment(u.username || '')
      const isTarget = Boolean(targetHandle && uname && uname.toLowerCase() === targetHandle)
      const statCandidate = {
        followerCount: firstFiniteMetric(u.edge_followed_by?.count, u.follower_count),
        followingCount: firstFiniteMetric(u.edge_follow?.count, u.following_count),
        worksCount: firstFiniteMetric(u.edge_owner_to_timeline_media?.count, u.media_count),
      }
      if (isTarget) matchedStats.push(statCandidate)
      else fallbackStats.push(statCandidate)

      const infoCandidate = {
        nickname: typeof u.full_name === 'string' && u.full_name.trim() ? u.full_name.trim() : null,
        handle: uname ? `@${uname}` : null,
        avatarUrl: sanitizeSafeHttpUrl(u.profile_pic_url_hd || u.profile_pic_url),
        bio: typeof u.biography === 'string' && u.biography.trim() ? u.biography.trim() : null,
        canonicalId: u.id || u.pk ? String(u.id || u.pk) : null,
        profileUrl: uname ? `https://www.instagram.com/${uname}/` : null,
      }
      if (isTarget) matchedProfiles.push(infoCandidate)
      else fallbackProfiles.push(infoCandidate)
    }

    const mediaNodes = walkJsonNodes(json, (n) => Boolean(
      (n.shortcode || n.code) && (n.taken_at_timestamp || n.taken_at || n.edge_liked_by || typeof n.like_count !== 'undefined')
    ))
    for (const m of mediaNodes) {
      const id = String(m.shortcode || m.code || m.id || '').trim()
      if (!id) continue
      const caption = String(m.edge_media_to_caption?.edges?.[0]?.node?.text || m.caption?.text || '').trim()
      const sidecarEdges = Array.isArray(m.edge_sidecar_to_children?.edges) ? m.edge_sidecar_to_children.edges : []
      const carouselMedia = Array.isArray(m.carousel_media) ? m.carousel_media : []
      const images = []
      for (const edge of sidecarEdges) {
        const u = sanitizeSafeHttpUrl(edge?.node?.display_url)
        if (u) images.push(u)
      }
      for (const cm of carouselMedia) {
        const u = sanitizeSafeHttpUrl(cm?.image_versions2?.candidates?.[0]?.url)
        if (u) images.push(u)
      }
      const coverUrl = sanitizeSafeHttpUrl(m.display_url)
        || sanitizeSafeHttpUrl(m.thumbnail_src)
        || sanitizeSafeHttpUrl(m.image_versions2?.candidates?.[0]?.url)
        || images[0]
        || null
      const videoUrl = sanitizeSafeHttpUrl(m.video_url)
        || sanitizeSafeHttpUrl(m.video_versions?.[0]?.url)
        || null
      const dur = Number(m.video_duration)
      const w = Number(m.dimensions?.width ?? m.original_width)
      const h = Number(m.dimensions?.height ?? m.original_height)
      const ratio = Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 ? w / h : null
      items.push({
        itemId: id,
        shortCode: id,
        title: caption.slice(0, 180),
        text: caption,
        mediaType: m.is_video || m.media_type === 2 ? 'video' : 'image',
        url: `https://www.instagram.com/p/${m.shortcode || m.code}/`,
        coverUrl,
        ...(videoUrl ? { videoUrl } : {}),
        ...(images.length > 0 ? { images } : {}),
        ...(Number.isFinite(dur) && dur > 0 ? { duration: Math.round(dur) } : {}),
        ...(ratio != null ? { ratio } : {}),
        publishedAtMs: normalizeTimestampMs(m.taken_at_timestamp ?? m.taken_at),
        viewCount: firstFiniteMetric(m.video_view_count, m.play_count, m.view_count),
        likeCount: firstFiniteMetric(m.edge_liked_by?.count, m.edge_media_preview_like?.count, m.like_count),
        commentCount: firstFiniteMetric(m.edge_media_to_comment?.count, m.comment_count),
      })
    }
  }

  for (const s of (matchedStats.length > 0 ? matchedStats : fallbackStats)) {
    stats = mergeProfileStats(stats, s)
  }
  const profileInfo = mergeProfileInfo(...(matchedProfiles.length > 0 ? matchedProfiles : fallbackProfiles))
  return { items: dedupeWorks(items), profileStats: stats, profileInfo }
}

export function createInstagramCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'instagram',
    urlPatterns: [/\/api\/v1\/users\/web_profile_info/i, /\/graphql\/query/i, /\/api\/v1\/feed\/user/i],
    resolveTargetUrl(account, _profile, target) {
      if (target) {
        const explicit = sanitizeSafeHttpUrl(target?.profileUrl)
        if (explicit) {
          const parsed = new URL(explicit)
          const match = /^\/@+([A-Za-z0-9._-]+)\/?$/.exec(parsed.pathname)
          if (match) {
            parsed.pathname = `/${match[1]}/`
            return parsed.toString()
          }
          return explicit
        }
        const uid = cleanHandleSegment(target?.handle || target?.externalId)
        return uid ? `https://www.instagram.com/${encodeURIComponent(uid)}/` : ''
      }
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://www.instagram.com/${encodeURIComponent(uid)}/` : 'https://www.instagram.com/'
    },
    parseNetworkResponses(responses, ctx) {
      return parseInstagramPayloads(responses, { target: ctx?.target })
    },
    async extractDomAndSsr({ cdp, target }) {
      const dom = await cdp.evalMain(`(() => {
        const metaDesc = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
        const nums = [...document.querySelectorAll('header section ul li')].map((li) => String(li.innerText || '').trim());
        const headerTitle = document.querySelector('header h2, header h1');
        const avatarImg = document.querySelector('header img');
        const domPosts = [];
        for (const a of document.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]')) {
          const href = a.getAttribute('href') || '';
          const m = href.match(/\\/(?:p|reel)\\/([A-Za-z0-9_-]+)/);
          if (!m) continue;
          const img = a.querySelector('img');
          domPosts.push({
            itemId: m[1],
            title: String(img?.getAttribute('alt') || '').trim().slice(0, 220),
            mediaType: href.includes('/reel/') ? 'video' : 'image',
            url: href.startsWith('http') ? href : ('https://www.instagram.com' + href),
            coverUrl: img ? img.getAttribute('src') : null,
          });
        }
        return {
          metaDesc,
          nums,
          nickname: headerTitle ? String(headerTitle.innerText || '').trim() : null,
          avatarUrl: avatarImg ? avatarImg.getAttribute('src') : null,
          domPosts,
        };
      })()`).catch(() => null)
      const worksCount = parseHumanCount(dom?.nums?.[0])
      const followerCount = parseHumanCount(dom?.nums?.[1])
      const followingCount = parseHumanCount(dom?.nums?.[2])
      const handle = cleanHandleSegment(target?.handle || target?.externalId || '')
      return {
        source: 'cdp_dom',
        profileStats: { followerCount, followingCount, worksCount },
        profileInfo: {
          nickname: dom?.nickname || null,
          handle: handle ? `@${handle}` : null,
          avatarUrl: dom?.avatarUrl || null,
        },
        items: (dom?.domPosts || []).map((p) => ({
          ...p,
          text: p.title,
          coverUrl: sanitizeSafeHttpUrl(p.coverUrl),
        })),
      }
    },
  })
}
