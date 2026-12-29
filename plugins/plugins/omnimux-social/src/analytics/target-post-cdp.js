import { sanitizePlatformVerificationUrl } from '../accounts/profile-url.js'
import { SocialError } from '../errors.js'
import { ANTI_BOT_CHALLENGE_SELECTOR, detectHumanAuthChallenge } from '../publish/adapters/common.js'
import { sanitizeSafeHttpUrl } from '../redact.js'
import { computeProxySignature } from './transport-matrix.js'
import { cleanHandleSegment, parseHumanCount, resolveAdaptiveNavTimeoutMs, waitForPageNavigationReady } from './collectors/common.js'
import { parseDouyinPayloads } from './collectors/douyin.js'
import { parseInstagramPayloads } from './collectors/instagram.js'
import { parseTikTokPayloads } from './collectors/tiktok.js'
import { parseXPayloads } from './collectors/x.js'
import { parseXhsPayloads } from './collectors/xhs.js'
import { parseYouTubePayloads } from './collectors/youtube.js'
import { extractPostIdFromUrl } from './target-url.js'

export const POST_NETWORK_PATTERNS = Object.freeze({
  tiktok: [/\/api\/item\/detail/i, /\/api\/post\/item_list/i, /item\/detail/i],
  x: [/\/graphql\/.*TweetResultByRestId/i, /\/graphql\/.*TweetDetail/i, /\/graphql\/.*UserTweets/i],
  youtube: [/\/youtubei\/v1\/player/i, /\/youtubei\/v1\/next/i, /\/youtubei\/v1\/browse/i],
  instagram: [/\/api\/v1\/media\/.*\/info/i, /\/graphql\/query/i, /\/api\/v1\/feed/i],
  douyin: [/\/aweme\/v1\/web\/aweme\/detail/i, /\/aweme\/v1\/web\/aweme\/post/i],
  xhs: [/\/api\/sns\/web\/v1\/feed/i, /\/api\/sns\/web\/v2\/note/i],
})

export const PLATFORM_PAYLOAD_PARSERS = Object.freeze({
  tiktok: parseTikTokPayloads,
  x: parseXPayloads,
  youtube: parseYouTubePayloads,
  instagram: parseInstagramPayloads,
  douyin: parseDouyinPayloads,
  xhs: parseXhsPayloads,
})

/**
 * Execute single-post browser CDP / DOM / network extraction for TargetDataCollector.
 */
export async function runPostCollection({
  canonicalPlatform,
  safeUrl,
  carrier,
  headless = true,
  autoClose = 'pool',
  blockMedia = true,
  hasProxy = false,
  cdpSession = undefined,
  driver,
  sessionPool,
  logger,
}) {
  const profileId = carrier.profileId
  const proxySignature = computeProxySignature({
    account: carrier.account,
    profile: carrier.profile,
    proxy: carrier.proxy,
  })
  let urlHint = ''
  try { urlHint = new URL(safeUrl).hostname } catch (err) {
    logger?.debug?.('omnimux-social: collectPost urlHint warning', { safeUrl, error: err?.message })
  }

  const executePostWithCdp = async (cdp, { cdpError = null, launchError = null, previousHref = '' } = {}) => {
    if (!cdp) {
      return {
        ok: false,
        status: 'failed',
        reasonCode: cdpError?.reasonCode || (launchError instanceof SocialError && launchError.code ? launchError.code : 'cdp_unavailable'),
        message: cdpError?.message || (launchError instanceof Error && launchError.message
          ? launchError.message
          : `Isolated CDP session unavailable for ${canonicalPlatform}.`),
      }
    }

    let capture = null
    let mediaBlocked = false
    try {
      if (blockMedia !== false && typeof cdp.setBlockedMedia === 'function') {
        mediaBlocked = Boolean(await cdp.setBlockedMedia(true).catch(() => false))
      }
      const patterns = POST_NETWORK_PATTERNS[canonicalPlatform] || [/\/api\//i, /graphql/i]
      if (typeof cdp.createNetworkCapture === 'function') {
        capture = cdp.createNetworkCapture({ urlPatterns: patterns, maxEntries: 60, platform: canonicalPlatform })
        await capture.start()
      }
      if (typeof cdp.call === 'function') {
        await cdp.call('Page.navigate', { url: safeUrl }).catch((err) => {
          logger?.warn?.('omnimux-social: collectPost Page.navigate warning', { safeUrl, error: err?.message })
          return null
        })
      }
      const effectiveNavTimeoutMs = resolveAdaptiveNavTimeoutMs({
        platform: canonicalPlatform,
        hasProxy: Boolean(hasProxy || carrier?.proxy),
      })
      const navState = await waitForPageNavigationReady(cdp, {
        timeoutMs: effectiveNavTimeoutMs,
        settleMs: 1_200,
        previousHref,
        targetUrl: safeUrl,
      })
      if (navState.wafDetected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          riskCategory: 'risk',
          verificationUrl: sanitizePlatformVerificationUrl(canonicalPlatform, safeUrl),
          message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
        }
      }
      const earlySignals = capture?.getRiskSignals?.() || []
      if (earlySignals.length > 0) {
        const sig = earlySignals[0]
        const safeVUrl = sanitizePlatformVerificationUrl(canonicalPlatform, sig.verificationUrl || safeUrl)
        if (sig.kind === 'rate_limit') {
          return {
            ok: false,
            status: 'failed',
            reasonCode: sig.reasonCode || 'http_429_rate_limit',
            riskCategory: 'risk',
            retryAfterSec: sig.retryAfterSec ?? null,
            verificationUrl: safeVUrl,
            message: '该平台触发频率限制，已提前终止本次采集。',
          }
        }
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: sig.reasonCode || 'needs_human_auth',
          riskCategory: sig.kind === 'auth_expired' ? 'auth' : 'risk',
          verificationUrl: safeVUrl,
          message: '该平台需要登录后采集或完成验证，请在「社媒运营」处理后重试。',
        }
      }

      const dom = await cdp.evalMain(`(() => {
        const meta = (prop) => {
          const el = document.querySelector('meta[property="' + prop + '"], meta[name="' + prop + '"]');
          return el ? String(el.getAttribute('content') || '').trim() : '';
        };
        let rehydration = null;
        let ytData = null;
        let ytPlayer = null;
        let renderData = null;
        let initialState = null;
        try {
          const r = document.querySelector('script#__UNIVERSAL_DATA_FOR_REHYDRATION__');
          if (r && r.textContent) rehydration = JSON.parse(r.textContent);
        } catch (err) { void err; }
        try {
          const rd = document.querySelector('script#RENDER_DATA');
          if (rd && rd.textContent) renderData = JSON.parse(decodeURIComponent(rd.textContent));
        } catch (err) { void err; }
        try {
          if (window.__INITIAL_STATE__) initialState = JSON.parse(JSON.stringify(window.__INITIAL_STATE__));
        } catch (err) { void err; }
        try {
          if (window.ytInitialData && typeof window.ytInitialData === 'object') ytData = window.ytInitialData;
          if (window.ytInitialPlayerResponse && typeof window.ytInitialPlayerResponse === 'object') ytPlayer = window.ytInitialPlayerResponse;
        } catch (err) { void err; }
        try {
          for (const sc of document.querySelectorAll('script')) {
            const txt = sc.textContent || '';
            if (!ytData && txt.includes('var ytInitialData =')) {
              const idx = txt.indexOf('var ytInitialData =');
              ytData = JSON.parse(txt.slice(idx + 'var ytInitialData ='.length).trim().replace(/;$/, ''));
            }
            if (!ytPlayer && txt.includes('var ytInitialPlayerResponse =')) {
              const idx = txt.indexOf('var ytInitialPlayerResponse =');
              ytPlayer = JSON.parse(txt.slice(idx + 'var ytInitialPlayerResponse ='.length).trim().replace(/;$/, ''));
            }
          }
        } catch (err) { void err; }
        const videoEl = document.querySelector('video');
        const sourceEl = videoEl ? videoEl.querySelector('source[src]') : null;
        const imgEls = [
          ...document.querySelectorAll(
            'article [data-testid="tweetPhoto"] img[src], .note-slider-img img[src], .swiper-slide img[src], main picture img[src]'
          ),
        ].map((i) => i.getAttribute('src')).filter(Boolean).slice(0, 12);
        const tweetText = document.querySelector('[data-testid="tweetText"]')?.innerText?.trim() || '';
        return {
          url: String(location.href || ''),
          title: String(document.title || ''),
          text: document.body ? String(document.body.innerText || '').slice(0, 4000) : '',
          wafMarker: document.querySelector(${JSON.stringify(ANTI_BOT_CHALLENGE_SELECTOR)}) ? 'anti_bot_waf_challenge' : '',
          ogTitle: meta('og:title') || meta('twitter:title'),
          ogDesc: meta('og:description') || meta('twitter:description') || meta('description'),
          ogImage: meta('og:image') || meta('twitter:image'),
          ogVideo: meta('og:video:secure_url') || meta('og:video') || meta('og:video:url'),
          authorName: meta('author') || meta('og:site_name'),
          videoSrc: videoEl?.getAttribute('src') || sourceEl?.getAttribute('src') || '',
          videoPoster: videoEl?.getAttribute('poster') || '',
          tweetText,
          domImages: imgEls,
          rehydration,
          ytData,
          ytPlayer,
          renderData,
          initialState,
        };
      })()`).catch((err) => {
        logger?.warn?.('omnimux-social: collectPost evalMain warning', { safeUrl, error: err?.message })
        return null
      })

      const challenge = detectHumanAuthChallenge(dom || { url: safeUrl, title: '', text: '' })
      if (challenge.detected) {
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: 'needs_human_auth',
          riskCategory: 'risk',
          verificationUrl: sanitizePlatformVerificationUrl(canonicalPlatform, challenge.verificationUrl || dom?.url || safeUrl),
          message: '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。',
        }
      }

      const responses = capture ? await capture.stop() : []
      const postRiskSignals = capture?.getRiskSignals?.() || []
      capture = null
      if (postRiskSignals.length > 0) {
        const sig = postRiskSignals[0]
        const safeVUrl = sanitizePlatformVerificationUrl(canonicalPlatform, sig.verificationUrl || dom?.url || safeUrl)
        if (sig.kind === 'rate_limit') {
          return {
            ok: false,
            status: 'failed',
            reasonCode: sig.reasonCode || 'http_429_rate_limit',
            riskCategory: 'risk',
            retryAfterSec: sig.retryAfterSec ?? null,
            verificationUrl: safeVUrl,
            message: '该平台触发频率限制，已提前终止本次采集。',
          }
        }
        return {
          ok: false,
          status: 'needs_human_auth',
          reasonCode: sig.reasonCode || 'needs_human_auth',
          riskCategory: sig.kind === 'auth_expired' ? 'auth' : 'risk',
          verificationUrl: safeVUrl,
          message: '该平台需要登录后采集或完成验证，请在「社媒运营」处理后重试。',
        }
      }
      const parser = PLATFORM_PAYLOAD_PARSERS[canonicalPlatform]
      const ssrPayload = dom?.rehydration || dom?.ytData || dom?.renderData || dom?.initialState || null
      const parsed = typeof parser === 'function'
        ? (canonicalPlatform === 'tiktok' || canonicalPlatform === 'youtube' || canonicalPlatform === 'douyin' || canonicalPlatform === 'xhs'
          ? parser(responses, ssrPayload)
          : parser(responses))
        : { items: [], profileStats: null, profileInfo: null }

      const ytPlayerDetails = dom?.ytPlayer?.videoDetails || null
      const wantedId = extractPostIdFromUrl(canonicalPlatform, safeUrl)
        || (canonicalPlatform === 'youtube' ? String(ytPlayerDetails?.videoId || '').trim() : '')
      const matchedItem = wantedId
        ? ((parsed.items || []).find((it) => String(it.itemId) === wantedId)
          || (canonicalPlatform === 'youtube' ? null : ((parsed.items || [])[0] || null)))
        : ((parsed.items || [])[0] || null)

      const ytDetailsMatch = Boolean(
        canonicalPlatform === 'youtube'
        && ytPlayerDetails
        && (!wantedId || !ytPlayerDetails.videoId || String(ytPlayerDetails.videoId) === wantedId),
      )
      const ytThumbs = ytPlayerDetails?.thumbnail?.thumbnails
      const ytDetailThumb = ytDetailsMatch && Array.isArray(ytThumbs) && ytThumbs.length > 0
        ? sanitizeSafeHttpUrl(ytThumbs[ytThumbs.length - 1]?.url)
        : null
      const title = (ytDetailsMatch ? ytPlayerDetails?.title : null)
        || matchedItem?.title
        || dom?.ogTitle
        || dom?.title
        || ''
      const text = (ytDetailsMatch ? ytPlayerDetails?.shortDescription : null)
        || matchedItem?.text
        || dom?.tweetText
        || dom?.ogDesc
        || title
        || ''
      const coverUrl = ytDetailThumb
        || sanitizeSafeHttpUrl(matchedItem?.coverUrl)
        || sanitizeSafeHttpUrl(dom?.ogImage)
        || sanitizeSafeHttpUrl(dom?.videoPoster)
        || ''
      const videoUrl = sanitizeSafeHttpUrl(matchedItem?.videoUrl)
        || sanitizeSafeHttpUrl(dom?.ogVideo)
        || sanitizeSafeHttpUrl(dom?.videoSrc)
        || null
      const isVideoPost = Boolean(videoUrl) || matchedItem?.mediaType === 'video' || ytDetailsMatch
      const images = []
      if (!isVideoPost) {
        const seenImages = new Set()
        const structuredImages = Array.isArray(matchedItem?.images) ? matchedItem.images : []
        const fallbackImages = structuredImages.length === 0
          ? [...(Array.isArray(dom?.domImages) ? dom.domImages : []), coverUrl]
          : []
        for (const candidate of [...structuredImages, ...fallbackImages]) {
          const safe = sanitizeSafeHttpUrl(candidate)
          if (safe && !seenImages.has(safe)) {
            seenImages.add(safe)
            images.push(safe)
          }
        }
      }
      const duration = (ytDetailsMatch && ytPlayerDetails?.lengthSeconds ? parseHumanCount(ytPlayerDetails.lengthSeconds) : null)
        ?? matchedItem?.duration
        ?? null
      const postedAt = matchedItem?.publishedAtMs ? new Date(matchedItem.publishedAtMs).toISOString() : null
      const type = isVideoPost
        ? 'video'
        : (matchedItem?.mediaType || (images.length > 0 ? 'image' : 'text'))

      if (!title && !text && !coverUrl && !videoUrl && images.length === 0) {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'no_analytics_payload',
          message: `未能从 ${canonicalPlatform} 帖子页面解析出有效内容。`,
        }
      }

      const info = parsed.profileInfo || {}
      return {
        ok: true,
        status: 'ok',
        source: responses.length > 0 && matchedItem ? 'cdp_network' : (ssrPayload ? 'cdp_ssr' : 'cdp_dom'),
        data: {
          title: String(title || '').trim(),
          text: String(text || '').trim(),
          cover_url: coverUrl,
          video_url: videoUrl,
          images,
          duration: typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
          posted_at: postedAt,
          type,
          author: {
            name: (ytDetailsMatch ? ytPlayerDetails?.author : null) || info.nickname || dom?.authorName || '',
            handle: info.handle || cleanHandleSegment(info.nickname || '') || '',
            avatar: sanitizeSafeHttpUrl(info.avatarUrl) || '',
          },
          stats: {
            views: (ytDetailsMatch && ytPlayerDetails?.viewCount ? parseHumanCount(ytPlayerDetails.viewCount) : null)
              ?? matchedItem?.viewCount
              ?? null,
            likes: matchedItem?.likeCount ?? null,
            comments: matchedItem?.commentCount ?? null,
            shares: matchedItem?.shareCount ?? null,
            saves: matchedItem?.collectCount ?? null,
          },
        },
      }
    } finally {
      if (capture) {
        await capture.stop().catch((err) => {
          logger?.warn?.('omnimux-social: collectPost capture.stop warning', { error: err?.message })
        })
      }
      if (mediaBlocked && typeof cdp.setBlockedMedia === 'function') {
        await cdp.setBlockedMedia(false).catch((err) => {
          logger?.warn?.('omnimux-social: collectPost setBlockedMedia(false) warning', { error: err?.message })
        })
      }
    }
  }

  if (sessionPool && typeof sessionPool.withSession === 'function' && !cdpSession) {
    return sessionPool.withSession({
      profileId,
      profile: carrier.profile,
      headless: headless !== false,
      autoClose,
      urlHint: urlHint || canonicalPlatform,
      proxySignature,
      purpose: 'target_post',
      isProfileRunning: Boolean(carrier.profile?.running === true || carrier.profile?.status === 'running'),
    }, async (lease) => {
      const outcome = await executePostWithCdp(lease.cdp, {
        cdpError: lease.cdpError,
        previousHref: lease.previousHref,
      })
      lease.markStatus?.(outcome.reasonCode === 'cdp_unavailable' ? 'cdp_error' : outcome.status)
      return outcome
    })
  }

  let cdp = cdpSession
  let ownsCdp = false
  let resultStatus = 'failed'
  let reused = Boolean(carrier.profile?.running === true || carrier.profile?.status === 'running')
  let tempTargetId = null
  let launchError = null

  try {
    if (!cdp) {
      if (typeof driver?.launchProfile === 'function') {
        let launched = null
        try {
          launched = await driver.launchProfile({
            id: profileId,
            cdp: true,
            background: headless !== false,
            reuseIfRunning: true,
          })
        } catch (err) {
          launchError = err
          logger?.warn?.('omnimux-social: collectPost launchProfile warning', {
            profileId,
            error: err instanceof Error ? err.message : String(err),
          })
        }
        if (launched?.reused) reused = true
        if (!launchError && typeof driver?.openCdpPage === 'function') {
          if (reused) {
            const controlCdp = await driver.openCdpPage({
              profileId,
              background: headless !== false,
              urlHint: urlHint || canonicalPlatform,
            }).catch((err) => {
              logger?.warn?.('omnimux-social: collectPost control attach warning', { profileId, error: err?.message })
              return null
            })
            if (controlCdp && typeof controlCdp.callBrowser === 'function') {
              const created = await controlCdp.callBrowser('Target.createTarget', { url: 'about:blank' }).catch((err) => {
                logger?.warn?.('omnimux-social: collectPost Target.createTarget warning', { profileId, error: err?.message })
                return null
              })
              if (created?.targetId) {
                tempTargetId = created.targetId
                const attached = await driver.openCdpPage({
                  profileId,
                  background: headless !== false,
                  targetId: tempTargetId,
                }).catch((err) => {
                  logger?.warn?.('omnimux-social: collectPost temp tab attach warning', { profileId, error: err?.message })
                  return null
                })
                if (!attached) {
                  await controlCdp.callBrowser('Target.closeTarget', { targetId: tempTargetId }).catch((err) => {
                    logger?.warn?.('omnimux-social: collectPost temp tab cleanup closeTarget warning', { profileId, error: err?.message })
                  })
                  tempTargetId = null
                }
                await controlCdp.dispose?.().catch((err) => {
                  logger?.warn?.('omnimux-social: collectPost control dispose warning', { profileId, error: err?.message })
                })
                cdp = attached
              } else {
                cdp = controlCdp
              }
            } else {
              cdp = controlCdp
            }
          } else {
            cdp = await driver.openCdpPage({
              profileId,
              background: headless !== false,
              urlHint: urlHint || canonicalPlatform,
            }).catch((err) => {
              logger?.warn?.('omnimux-social: collectPost openCdpPage warning', { profileId, error: err?.message })
              return null
            })
          }
          ownsCdp = Boolean(cdp)
        }
      } else if (typeof driver?.openCdpPage === 'function') {
        if (typeof driver?.openUrl === 'function') {
          const opened = await driver.openUrl({
            profileId,
            url: safeUrl,
            background: headless !== false,
            cdp: true,
            reuseIfRunning: true,
          }).catch((err) => {
            launchError = err
            logger?.warn?.('omnimux-social: collectPost openUrl warning', { profileId, error: err?.message })
            return null
          })
          if (opened?.reused) reused = true
        }
        cdp = await driver.openCdpPage({
          profileId,
          background: headless !== false,
          urlHint: urlHint || canonicalPlatform,
        }).catch((err) => {
          logger?.warn?.('omnimux-social: collectPost openCdpPage fallback warning', { profileId, error: err?.message })
          return null
        })
        ownsCdp = Boolean(cdp)
      }
    }

    const outcome = await executePostWithCdp(cdp, { launchError })
    resultStatus = outcome.status
    return outcome
  } finally {
    if (ownsCdp && cdp) {
      if (tempTargetId && typeof cdp.callBrowser === 'function') {
        await cdp.callBrowser('Target.closeTarget', { targetId: tempTargetId }).catch((err) => {
          logger?.warn?.('omnimux-social: collectPost Target.closeTarget warning', { error: err?.message })
        })
      }
      await cdp.dispose?.().catch((err) => {
        logger?.warn?.('omnimux-social: collectPost cdp.dispose warning', { error: err?.message })
      })
    }
    if (
      !reused &&
      autoClose !== false &&
      (headless !== false || resultStatus !== 'needs_human_auth') &&
      typeof driver?.stopProfile === 'function'
    ) {
      await driver.stopProfile({ id: profileId }).catch((err) => {
        logger?.warn?.('omnimux-social: collectPost stopProfile warning', { profileId, error: err?.message })
      })
    }
  }
}
