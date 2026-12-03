import {
  cleanHandleSegment,
  createPlatformAnalyticsCollector,
  dedupeWorks,
  firstFiniteMetric,
  mergeProfileStats,
  parseHumanCount,
  walkJsonNodes,
} from './common.js'

function readYtText(node) {
  if (!node) return ''
  if (typeof node === 'string') return node
  if (typeof node.simpleText === 'string') return node.simpleText
  if (Array.isArray(node.runs)) return node.runs.map((r) => r?.text || '').join('')
  return ''
}

export function parseYouTubePayloads(responses = [], ytInitialData = null) {
  const items = []
  let stats = null
  const jsonSources = responses.map((r) => r?.json).filter(Boolean)
  if (ytInitialData && typeof ytInitialData === 'object') jsonSources.push(ytInitialData)

  for (const json of jsonSources) {
    const subNodes = walkJsonNodes(json, (n) => Boolean(n.subscriberCountText || n.videoCountText))
    for (const s of subNodes) {
      stats = mergeProfileStats(stats, {
        followerCount: parseHumanCount(readYtText(s.subscriberCountText)),
        worksCount: parseHumanCount(readYtText(s.videoCountText)),
      })
    }

    const vidNodes = walkJsonNodes(json, (n) => (
      typeof n.videoId === 'string' && (n.title || n.headline || n.viewCountText || n.shortViewCountText)
    ))
    for (const v of vidNodes) {
      const id = String(v.videoId || '').trim()
      if (!id || id.length < 6) continue
      const viewText = readYtText(v.viewCountText) || readYtText(v.shortViewCountText)
      items.push({
        itemId: id,
        title: readYtText(v.title) || readYtText(v.headline),
        mediaType: 'video',
        url: `https://www.youtube.com/watch?v=${id}`,
        viewCount: firstFiniteMetric(v.viewCount, viewText),
        likeCount: firstFiniteMetric(v.likeCount),
        commentCount: firstFiniteMetric(v.commentCount),
      })
    }
  }
  return { items: dedupeWorks(items), profileStats: stats }
}

export function createYouTubeCollector() {
  return createPlatformAnalyticsCollector({
    platform: 'youtube',
    urlPatterns: [/\/youtubei\/v1\/browse/i, /\/youtubei\/v1\/creator/i],
    resolveTargetUrl(account) {
      const uid = cleanHandleSegment(account?.handle)
      return uid ? `https://www.youtube.com/@${uid}/videos` : 'https://studio.youtube.com/'
    },
    parseNetworkResponses(responses) {
      return parseYouTubePayloads(responses, null)
    },
    async extractDomAndSsr({ cdp }) {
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
        } catch {}
        const subs = document.querySelector('#subscriber-count, yt-content-metadata-view-model');
        const domPosts = [];
        for (const card of document.querySelectorAll('ytd-rich-item-renderer, ytd-grid-video-renderer')) {
          const link = card.querySelector('a#video-title-link, a#video-title, a[href*="/watch?v="]');
          const href = link?.getAttribute('href') || '';
          const m = href.match(/[?&]v=([A-Za-z0-9_-]{6,})/);
          if (!m) continue;
          const meta = card.querySelector('#metadata-line');
          domPosts.push({
            itemId: m[1],
            title: String(link?.innerText || link?.getAttribute('title') || '').trim(),
            url: 'https://www.youtube.com/watch?v=' + m[1],
            views: meta ? String(meta.innerText || '').split('\\n')[0] : null,
          });
        }
        return {
          initialData,
          subscribers: subs ? String(subs.innerText || '').trim() : null,
          domPosts,
        };
      })()`).catch(() => null)

      const ssr = dom?.initialData ? parseYouTubePayloads([], dom.initialData) : { items: [], profileStats: null }
      const domItems = (dom?.domPosts || []).map((p) => ({
        itemId: p.itemId,
        title: p.title,
        mediaType: 'video',
        url: p.url,
        viewCount: parseHumanCount(p.views),
      }))
      return {
        source: dom?.initialData ? 'cdp_ssr' : 'cdp_dom',
        items: dedupeWorks([...ssr.items, ...domItems]),
        profileStats: mergeProfileStats(ssr.profileStats, {
          followerCount: parseHumanCount(dom?.subscribers),
        }),
      }
    },
  })
}
