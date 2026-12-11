import {
  cleanHandleSegment,
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileInfo,
  mergeProfileStats,
  parseHumanCount,
  sanitizeSafeHttpUrl,
  walkJsonNodes,
} from './common.js'

function readYtText(node) {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (typeof node.simpleText === 'string') return node.simpleText
  if (Array.isArray(node.runs)) return node.runs.map((r) => r?.text || '').join('')
  return ''
}

function parseDurationLabel(raw) {
  const text = String(raw || '').trim()
  if (!/^\d{1,3}(?::\d{1,2}){1,2}$/.test(text)) return null
  const parts = text.split(':').map(Number)
  if (parts.some((n) => !Number.isFinite(n))) return null
  if (parts.length === 2) return parts[0] * 60 + parts[1]
  return parts[0] * 3600 + parts[1] * 60 + parts[2]
}

function pickLastThumb(thumbnails) {
  if (!Array.isArray(thumbnails) || thumbnails.length === 0) return null
  for (let i = thumbnails.length - 1; i >= 0; i -= 1) {
    const u = sanitizeSafeHttpUrl(thumbnails[i]?.url)
    if (u) return u
  }
  return null
}

function normalizeYouTubeTargetUrl(rawUrl) {
  const safe = sanitizeSafeHttpUrl(rawUrl)
  if (!safe) return null
  try {
    const u = new URL(safe)
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts.length === 1 && parts[0].startsWith('@')) {
      u.pathname = `/${parts[0]}/videos`
    } else if (parts.length === 2 && ['channel', 'c', 'user'].includes(parts[0])) {
      u.pathname = `/${parts[0]}/${parts[1]}/videos`
    }
    return u.toString()
  } catch {
    return safe
  }
}

export function parseYouTubePayloads(responses = [], ytInitialData = null, opts = {}) {
  const items = []
  let stats = null
  const matchedStats = []
  const fallbackStats = []
  const matchedProfiles = []
  const fallbackProfiles = []
  const targetUrlStr = String(opts?.target?.profileUrl || '')
  const chMatch = targetUrlStr.match(/\/channel\/(UC[\w-]{22})/i)
  const atMatch = targetUrlStr.match(/\/@([^/?#]+)/)
  const rawExt = String(opts?.target?.externalId || '').trim()
  const targetChannelId = /^UC[\w-]{22}$/.test(rawExt) ? rawExt : (chMatch ? chMatch[1] : '')
  const rawAt = atMatch ? (/%[0-9A-Fa-f]{2}/.test(atMatch[1]) ? atMatch[1] : atMatch[1]) : ''
  const targetHandle = cleanHandleSegment(opts?.target?.handle || rawAt).toLowerCase()
  const matchesYouTubeTarget = ({ channelId, urls = [], title = '' }) => {
    if (targetChannelId && channelId && String(channelId).trim() === targetChannelId) return true
    if (targetHandle) {
      for (const u of urls) {
        const lower = String(u || '').toLowerCase()
        if (lower.includes(`/@${targetHandle}`) || lower.endsWith(`/${targetHandle}`)) return true
      }
      if (title && cleanHandleSegment(title).toLowerCase() === targetHandle) return true
    }
    return false
  }
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (ytInitialData && typeof ytInitialData === 'object') jsonSources.push(ytInitialData)

  for (const json of jsonSources) {
    const subNodes = walkJsonNodes(json, (n) => Boolean(n.subscriberCountText || n.videoCountText))
    for (const s of subNodes) {
      const statCandidate = {
        followerCount: parseHumanCount(readYtText(s.subscriberCountText)),
        worksCount: parseHumanCount(readYtText(s.videoCountText)),
      }
      const isTarget = matchesYouTubeTarget({
        channelId: s.channelId || s.externalId,
        urls: [s.channelUrl, s.vanityChannelUrl, s.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl],
        title: typeof s.title === 'string' ? s.title : '',
      })
      if (isTarget) matchedStats.push(statCandidate)
      else fallbackStats.push(statCandidate)
    }

    const metaNodes = walkJsonNodes(json, (n) => Boolean(
      n.channelMetadataRenderer || n.c4TabbedHeaderRenderer || n.pageHeaderRenderer
    ))
    for (const m of metaNodes) {
      if (m.channelMetadataRenderer && typeof m.channelMetadataRenderer === 'object') {
        const cm = m.channelMetadataRenderer
        const canonicalId = /^UC[\w-]{22}$/.test(String(cm.externalId || '')) ? String(cm.externalId) : null
        const candidate = {
          nickname: typeof cm.title === 'string' ? cm.title.trim() : null,
          bio: typeof cm.description === 'string' ? cm.description.trim() : null,
          avatarUrl: pickLastThumb(cm.avatar?.thumbnails),
          canonicalId,
          profileUrl: sanitizeSafeHttpUrl(cm.channelUrl || cm.vanityChannelUrl),
        }
        const isTarget = matchesYouTubeTarget({
          channelId: cm.externalId,
          urls: [cm.channelUrl, cm.vanityChannelUrl],
          title: cm.title,
        })
        if (isTarget) matchedProfiles.push(candidate)
        else fallbackProfiles.push(candidate)
      }
      if (m.c4TabbedHeaderRenderer && typeof m.c4TabbedHeaderRenderer === 'object') {
        const hdr = m.c4TabbedHeaderRenderer
        const canonicalId = /^UC[\w-]{22}$/.test(String(hdr.channelId || '')) ? String(hdr.channelId) : null
        const candidate = {
          nickname: typeof hdr.title === 'string' ? hdr.title.trim() : null,
          avatarUrl: pickLastThumb(hdr.avatar?.thumbnails),
          canonicalId,
        }
        const isTarget = matchesYouTubeTarget({
          channelId: hdr.channelId,
          urls: [hdr.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl],
          title: hdr.title,
        })
        if (isTarget) matchedProfiles.push(candidate)
        else fallbackProfiles.push(candidate)
      }
      if (m.pageHeaderRenderer && typeof m.pageHeaderRenderer === 'object') {
        const ph = m.pageHeaderRenderer
        const content = ph.content?.pageHeaderViewModel
        const nickname = ph.pageTitle || readYtText(content?.title?.dynamicTextViewModel?.text) || null
        const handleText = readYtText(content?.metadata?.contentMetadataViewModel?.metadataRows?.[0]?.metadataParts?.[0]?.text)
        const candidate = {
          nickname,
          handle: cleanHandleSegment(handleText) ? `@${cleanHandleSegment(handleText)}` : null,
          avatarUrl: pickLastThumb(content?.image?.decoratedAvatarViewModel?.avatar?.avatarViewModel?.image?.sources),
          bio: readYtText(content?.description?.descriptionPreviewViewModel?.description) || null,
        }
        const isTarget = matchesYouTubeTarget({
          channelId: null,
          urls: handleText ? [`/@${cleanHandleSegment(handleText)}`] : [],
          title: nickname,
        })
        if (isTarget) matchedProfiles.push(candidate)
        else fallbackProfiles.push(candidate)
      }
    }

    const vidNodes = walkJsonNodes(json, (n) => (
      typeof n.videoId === 'string' && (n.title || n.headline || n.viewCountText || n.shortViewCountText)
    ))
    for (const v of vidNodes) {
      const id = String(v.videoId || '').trim()
      if (!id || id.length < 6) continue
      const viewText = readYtText(v.viewCountText) || readYtText(v.shortViewCountText)
      const title = readYtText(v.title) || readYtText(v.headline)
      const desc = readYtText(v.descriptionSnippet) || title
      const coverUrl = pickLastThumb(v.thumbnail?.thumbnails) || `https://i.ytimg.com/vi/${id}/hqdefault.jpg`
      const duration = parseDurationLabel(readYtText(v.lengthText))
      items.push({
        itemId: id,
        title,
        text: desc,
        mediaType: 'video',
        url: `https://www.youtube.com/watch?v=${id}`,
        coverUrl,
        ...(duration != null ? { duration } : {}),
        viewCount: firstFiniteMetric(v.viewCount, viewText),
        likeCount: firstFiniteMetric(v.likeCount),
        commentCount: firstFiniteMetric(v.commentCount),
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

export function createYouTubeCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'youtube',
    urlPatterns: [/\/youtubei\/v1\/browse/i, /\/youtubei\/v1\/creator/i],
    resolveTargetUrl(account, _profile, target) {
      if (target) {
        const extId = cleanHandleSegment(target?.externalId)
        if (/^UC[\w-]{22}$/.test(extId)) {
          return `https://www.youtube.com/channel/${extId}/videos`
        }
        const normalized = normalizeYouTubeTargetUrl(target?.profileUrl)
        if (normalized) return normalized
        const uid = cleanHandleSegment(target?.handle || extId)
        return uid ? `https://www.youtube.com/@${encodeURIComponent(uid)}/videos` : ''
      }
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://www.youtube.com/@${encodeURIComponent(uid)}/videos` : 'https://studio.youtube.com/'
    },
    parseNetworkResponses(responses, ctx) {
      return parseYouTubePayloads(responses, null, { target: ctx?.target })
    },
    async extractDomAndSsr({ cdp, target }) {
      const dom = await cdp.evalMain(`(() => {
        let initialData = null;
        try {
          for (const sc of document.querySelectorAll('script')) {
            const txt = sc.textContent || '';
            const idx = txt.indexOf('var ytInitialData =');
            if (idx >= 0) {
              const jsonText = txt.slice(idx + 'var ytInitialData ='.length).trim().replace(/;$/, '');
              initialData = JSON.parse(jsonText);
              break;
            }
          }
        } catch (err) { void err; }
        const subs = document.querySelector('#subscriber-count, yt-content-metadata-view-model');
        const nameEl = document.querySelector('#channel-name yt-formatted-string, yt-dynamic-text-view-model h1');
        const avatarEl = document.querySelector('#avatar img, yt-avatar-shape img');
        const canonicalHref = document.querySelector('link[rel="canonical"]')?.getAttribute('href') || '';
        const metaId = document.querySelector('meta[itemprop="identifier"]')?.getAttribute('content') || '';
        const domPosts = [];
        for (const card of document.querySelectorAll('ytd-rich-item-renderer, ytd-grid-video-renderer')) {
          const link = card.querySelector('a#video-title-link, a#video-title, a[href*="/watch?v="]');
          const href = link?.getAttribute('href') || '';
          const m = href.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
          if (!m) continue;
          const meta = card.querySelector('#metadata-line');
          const thumb = card.querySelector('img#img, ytd-thumbnail img');
          domPosts.push({
            itemId: m[1],
            title: String(link?.innerText || link?.getAttribute('title') || '').trim(),
            url: 'https://www.youtube.com/watch?v=' + m[1],
            coverUrl: thumb?.getAttribute('src') || ('https://i.ytimg.com/vi/' + m[1] + '/hqdefault.jpg'),
            views: meta ? String(meta.innerText || '').split('\\n')[0] : null,
          });
        }
        return {
          initialData,
          subscribers: subs ? String(subs.innerText || '').trim() : null,
          nickname: nameEl ? String(nameEl.innerText || '').trim() : null,
          avatarUrl: avatarEl ? avatarEl.getAttribute('src') : null,
          canonicalId: metaId || (canonicalHref.match(/\\/(UC[\\w-]{22})/)?.[1] || null),
          domPosts,
        };
      })()`).catch(() => null)

      const ssr = dom?.initialData
        ? parseYouTubePayloads([], dom.initialData, { target })
        : { items: [], profileStats: null, profileInfo: null }
      const domItems = (dom?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        text: p.title,
        mediaType: 'video',
        url: p.url,
        coverUrl: sanitizeSafeHttpUrl(p.coverUrl),
        viewCount: parseHumanCount(p.views),
      }))
      return {
        source: dom?.initialData ? 'cdp_ssr' : 'cdp_dom',
        items: dedupeWorks([...ssr.items, ...domItems]),
        profileStats: mergeProfileStats(ssr.profileStats, {
          followerCount: parseHumanCount(dom?.subscribers),
        }),
        profileInfo: mergeProfileInfo(ssr.profileInfo, {
          nickname: dom?.nickname,
          avatarUrl: dom?.avatarUrl,
          canonicalId: dom?.canonicalId,
        }),
      }
    },
  })
}
