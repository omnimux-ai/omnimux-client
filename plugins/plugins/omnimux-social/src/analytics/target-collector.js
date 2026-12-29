import { SocialError } from '../errors.js'
import { redactLogLine } from '../redact.js'
import { resolveExitKey } from '../risk/controller.js'
import { computeProxySignature, resolveTransport, shouldFallbackToBrowser } from './transport-matrix.js'
import { createTargetCarrierResolver } from './target-carrier.js'
import { runPostCollection } from './target-post-cdp.js'
import {
  TARGET_DATA_PLATFORMS,
  assertPlatformTargetUrl,
  assertSafeSegment,
  buildProfileSuccessResponse,
  clampInt,
  formatCarrier,
  inferPlatformFromUrl,
  normalizeTargetPlatform,
  resolveValidatedTargetUrl,
} from './target-url.js'

export { assertPlatformTargetUrl }

/**
 * Stateless read-only target profile & single-post browser collector for cross-plugin consumption (`omnimuxSocial`),
 * HTTP routes (`/omnimux/social/data/*`), and the `social_data_collect` Agent tool.
 * Never writes target/competitor results into `analyticsStore`.
 */
export function createTargetDataCollector({
  accountsStore,
  driver,
  riskController,
  collectors,
  sessionPool = null,
  directRegistry = null,
  configStore = null,
  notifier = null,
  logger,
  now = () => Date.now(),
} = {}) {
  const {
    withProfileLock,
    ensureRuntimeReady,
    checkExplicitAgentAccountUsable,
    resolveCarrier,
  } = createTargetCarrierResolver({
    accountsStore,
    driver,
    riskController,
    sessionPool,
    logger,
  })

  async function loadConfigSafe() {
    if (!configStore || typeof configStore.load !== 'function') return {}
    return configStore.load().catch(() => ({}))
  }

  function getCapabilities() {
    return {
      ok: true,
      channel: 'omnimux_social',
      platforms: [...TARGET_DATA_PLATFORMS],
      supportsTargetProfile: true,
      supportsPost: true,
    }
  }

  async function collectProfile({
    platform,
    handle,
    externalId,
    profileUrl,
    accountId,
    limit = 20,
    maxScrolls = 2,
    headless = true,
    autoClose = 'pool',
    allowAnonymousProfile = true,
    caller = 'ui',
    cdpSession = undefined,
  } = {}) {
    const canonicalPlatform = normalizeTargetPlatform(platform)
    const rawHandleProvided = handle !== undefined && handle !== null && String(handle).trim() !== ''
    const rawExternalIdProvided = externalId !== undefined && externalId !== null && String(externalId).trim() !== ''
    const safeHandle = rawHandleProvided ? assertSafeSegment(handle, 'handle', { stripLeadingAt: true }) : ''
    const safeExternalId = rawExternalIdProvided ? assertSafeSegment(externalId, 'externalId') : ''
    const hasProfileUrl = profileUrl !== undefined && profileUrl !== null && String(profileUrl).trim() !== ''

    const preBlocked = await checkExplicitAgentAccountUsable(canonicalPlatform, accountId, caller)
    if (preBlocked) return preBlocked

    if (!hasProfileUrl && !safeHandle && !safeExternalId) {
      throw new SocialError('invalid-input', 'At least one of profileUrl, handle, or externalId is required')
    }

    const safeProfileUrl = resolveValidatedTargetUrl(canonicalPlatform, {
      profileUrl,
      handle: safeHandle,
      externalId: safeExternalId,
    })
    const safeLimit = clampInt(limit, 1, 100, 20)
    const target = {
      platform: canonicalPlatform,
      handle: safeHandle,
      externalId: safeExternalId,
      profileUrl: safeProfileUrl,
    }

    if (!cdpSession) {
      const config = await loadConfigSafe()
      const transport = resolveTransport({
        config,
        platform: canonicalPlatform,
        operation: 'target_profile',
        directRegistry,
      })
      if (transport.effectiveMode === 'unavailable') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          channel: 'omnimux_social',
          platform: canonicalPlatform,
          carrier: { kind: 'direct_http', accountId: null, profileId: null, handle: null },
          message: transport.reason || '当前平台采集通道不可用',
          collected_at: new Date(now()).toISOString(),
        }
      }
      const directAdapter = transport.directFirst && directRegistry?.get?.(canonicalPlatform)
      if (directAdapter && typeof directAdapter.collectProfile === 'function') {
        const directCarrier = { kind: 'direct_http', accountId: null, profileId: null, handle: null }
        const directOutcome = await directAdapter.collectProfile({
          target,
          safeProfileUrl,
          limit: safeLimit,
        }).catch((err) => ({
          ok: false,
          status: 'failed',
          reasonCode: err instanceof SocialError ? err.code : 'direct_http_error',
          message: err instanceof Error ? err.message : String(err),
        }))
        if (directOutcome?.ok) {
          return buildProfileSuccessResponse({
            canonicalPlatform,
            publicCarrier: directCarrier,
            safeProfileUrl,
            safeHandle,
            safeLimit,
            outcome: { ...directOutcome, source: directOutcome.source || 'direct_http' },
            collectedAt: new Date(now()).toISOString(),
          })
        }
        if (!shouldFallbackToBrowser(transport, directOutcome) || transport.effectiveMode === 'api') {
          return {
            ok: false,
            status: directOutcome?.status || 'failed',
            reasonCode: directOutcome?.reasonCode || 'no_analytics_payload',
            channel: 'omnimux_social',
            platform: canonicalPlatform,
            carrier: directCarrier,
            message: redactLogLine(String(directOutcome?.message || '目标账号采集失败')),
            collected_at: new Date(now()).toISOString(),
          }
        }
        logger?.debug?.('omnimux-social: direct_http collectProfile compat fallback to resident browser', {
          platform: canonicalPlatform,
          reasonCode: directOutcome?.reasonCode || null,
        })
      }
    }

    const ready = await ensureRuntimeReady(canonicalPlatform)
    if (!ready.ok) return ready

    const carrierRes = await resolveCarrier({
      platform: canonicalPlatform,
      accountId,
      allowAnonymousProfile,
      caller,
    })
    if (!carrierRes.ok) return carrierRes

    const carrier = carrierRes.carrier
    const publicCarrier = formatCarrier(carrier)
    const collector = collectors.get(canonicalPlatform)
    const proxySignature = computeProxySignature({
      account: carrier.account,
      profile: carrier.profile,
      proxy: carrier.proxy,
    })
    const syntheticAccount = carrier.account || {
      id: 'target_collector',
      platform: canonicalPlatform,
      handle: safeHandle || safeExternalId || '',
      profileId: carrier.profileId,
    }

    const targetCfg = await loadConfigSafe()
    const blockMedia = targetCfg?.collectionBlockMedia !== false
    let outcome
    const runCollect = () => collector.collect({
      driver,
      account: syntheticAccount,
      profile: carrier.profile,
      target,
      headless: headless !== false,
      autoClose,
      sessionPool: !cdpSession ? sessionPool : null,
      proxySignature,
      hasProxy: Boolean(carrier.proxy || carrier.account?.proxyId),
      blockMedia,
      maxScrolls: clampInt(maxScrolls, 0, 8, 2),
      cdpSession,
      isProfileRunning: Boolean(carrier.profile?.running === true || carrier.profile?.status === 'running'),
      logger,
    })
    try {
      outcome = (sessionPool && !cdpSession)
        ? await runCollect()
        : await withProfileLock(carrier.profileId, runCollect)
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        reasonCode: err instanceof SocialError ? err.code : 'collection_failed',
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message: redactLogLine(err instanceof Error ? err.message : String(err)),
        collected_at: new Date(now()).toISOString(),
      }
    }

    const collectedAt = new Date(now()).toISOString()
    const carrierExitKey = carrier.kind === 'account'
      ? resolveExitKey({ account: carrier.account, proxy: carrier.proxy, profile: carrier.profile })
      : null
    if (!outcome?.ok) {
      if (carrier.kind === 'account' && carrier.accountId && (outcome?.status === 'needs_human_auth' || outcome?.riskCategory === 'risk')) {
        const isAuthExpired = outcome?.riskCategory === 'auth'
        if (riskController && typeof riskController.recordReadRisk === 'function') {
          await riskController.recordReadRisk({
            accountId: carrier.accountId,
            platform: canonicalPlatform,
            exitKey: carrierExitKey,
            category: isAuthExpired ? 'auth' : (outcome?.status === 'needs_human_auth' ? 'captcha' : 'risk'),
            reason: outcome?.reasonCode || outcome?.status || 'read_risk',
            verificationUrl: outcome?.verificationUrl || null,
            severe: outcome?.status === 'needs_human_auth' && !isAuthExpired,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: target-collector recordReadRisk warning', { error: err?.message })
          })
        }
        if (outcome?.status === 'needs_human_auth' && isAuthExpired) {
          await accountsStore.update(carrier.accountId, { loginState: 'needs_login', lastProbedAt: collectedAt }, { caller: 'ui' }).catch(() => {})
        }
        void notifier?.notifyRiskAlert?.({
          account: carrier.account,
          eventType: isAuthExpired ? 'login_expired' : (outcome?.status === 'needs_human_auth' ? 'captcha_detected' : 'read_risk'),
          reason: outcome?.message || outcome?.reasonCode || 'read_risk',
          verificationUrlPresent: Boolean(outcome?.verificationUrl),
        })?.catch(() => {})
      }
      const reasonCode = outcome?.status === 'needs_human_auth'
        ? 'needs_human_auth'
        : (outcome?.reasonCode || 'no_analytics_payload')
      const message = outcome?.status === 'needs_human_auth'
        ? '该平台需要登录后采集，请在「社媒运营」中登录对应平台账号或完成验证后重试。'
        : redactLogLine(String(outcome?.message || '目标账号采集失败'))
      return {
        ok: false,
        status: outcome?.status || 'failed',
        reasonCode,
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message,
        collected_at: collectedAt,
      }
    }
    if (carrier.kind === 'account' && carrier.accountId && typeof riskController?.recordReadSuccess === 'function') {
      await riskController.recordReadSuccess({ accountId: carrier.accountId, exitKey: carrierExitKey }).catch(() => {})
    }

    return buildProfileSuccessResponse({
      canonicalPlatform,
      publicCarrier,
      safeProfileUrl,
      safeHandle,
      safeLimit,
      outcome,
      collectedAt,
    })
  }

  async function collectPost({
    platform,
    url,
    accountId,
    headless = true,
    autoClose = 'pool',
    allowAnonymousProfile = true,
    caller = 'ui',
    cdpSession = undefined,
  } = {}) {
    const rawPlatform = platform || inferPlatformFromUrl(url)
    const canonicalPlatform = normalizeTargetPlatform(rawPlatform)
    const preBlocked = await checkExplicitAgentAccountUsable(canonicalPlatform, accountId, caller)
    if (preBlocked) return preBlocked

    const safeUrl = assertPlatformTargetUrl(canonicalPlatform, url)

    if (!cdpSession) {
      const config = await loadConfigSafe()
      const transport = resolveTransport({
        config,
        platform: canonicalPlatform,
        operation: 'target_post',
        directRegistry,
      })
      if (transport.effectiveMode === 'unavailable') {
        return {
          ok: false,
          status: 'failed',
          reasonCode: 'direct_http_unavailable',
          channel: 'omnimux_social',
          platform: canonicalPlatform,
          carrier: { kind: 'direct_http', accountId: null, profileId: null, handle: null },
          message: transport.reason || '当前平台采集通道不可用',
          collected_at: new Date(now()).toISOString(),
        }
      }
      const directAdapter = transport.directFirst && directRegistry?.get?.(canonicalPlatform)
      if (directAdapter && typeof directAdapter.collectPost === 'function') {
        const directCarrier = { kind: 'direct_http', accountId: null, profileId: null, handle: null }
        const directOutcome = await directAdapter.collectPost({ url: safeUrl }).catch((err) => ({
          ok: false,
          status: 'failed',
          reasonCode: err instanceof SocialError ? err.code : 'direct_http_error',
          message: err instanceof Error ? err.message : String(err),
        }))
        const collectedAt = new Date(now()).toISOString()
        if (directOutcome?.ok) {
          return {
            ok: true,
            status: 'ok',
            source: directOutcome.source || 'direct_http',
            channel: 'omnimux_social',
            platform: canonicalPlatform,
            carrier: directCarrier,
            data: directOutcome.data,
            collected_at: collectedAt,
            message: `Collected post data from ${canonicalPlatform}.`,
          }
        }
        if (!shouldFallbackToBrowser(transport, directOutcome) || transport.effectiveMode === 'api') {
          return {
            ok: false,
            status: directOutcome?.status || 'failed',
            reasonCode: directOutcome?.reasonCode || 'no_analytics_payload',
            channel: 'omnimux_social',
            platform: canonicalPlatform,
            carrier: directCarrier,
            message: redactLogLine(String(directOutcome?.message || '帖子采集失败')),
            collected_at: collectedAt,
          }
        }
        logger?.debug?.('omnimux-social: direct_http collectPost compat fallback to resident browser', {
          platform: canonicalPlatform,
          reasonCode: directOutcome?.reasonCode || null,
        })
      }
    }

    const ready = await ensureRuntimeReady(canonicalPlatform)
    if (!ready.ok) return ready

    const carrierRes = await resolveCarrier({
      platform: canonicalPlatform,
      accountId,
      allowAnonymousProfile,
      caller,
    })
    if (!carrierRes.ok) return carrierRes

    const carrier = carrierRes.carrier
    const publicCarrier = formatCarrier(carrier)
    const postCfg = await loadConfigSafe()
    const blockMedia = postCfg?.collectionBlockMedia !== false
    let outcome
    const runPost = () => runPostCollection({
      canonicalPlatform,
      safeUrl,
      carrier,
      headless: headless !== false,
      autoClose,
      blockMedia,
      hasProxy: Boolean(carrier.proxy || carrier.account?.proxyId),
      cdpSession,
      driver,
      sessionPool,
      logger,
    })
    try {
      outcome = (sessionPool && !cdpSession)
        ? await runPost()
        : await withProfileLock(carrier.profileId, runPost)
    } catch (err) {
      return {
        ok: false,
        status: 'failed',
        reasonCode: err instanceof SocialError ? err.code : 'collection_failed',
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message: redactLogLine(err instanceof Error ? err.message : String(err)),
        collected_at: new Date(now()).toISOString(),
      }
    }

    const collectedAt = new Date(now()).toISOString()
    const postExitKey = carrier.kind === 'account'
      ? resolveExitKey({ account: carrier.account, proxy: carrier.proxy, profile: carrier.profile })
      : null
    if (!outcome?.ok) {
      if (carrier.kind === 'account' && carrier.accountId && (outcome?.status === 'needs_human_auth' || outcome?.riskCategory === 'risk')) {
        const isAuthExpired = outcome?.riskCategory === 'auth'
        if (riskController && typeof riskController.recordReadRisk === 'function') {
          await riskController.recordReadRisk({
            accountId: carrier.accountId,
            platform: canonicalPlatform,
            exitKey: postExitKey,
            category: isAuthExpired ? 'auth' : (outcome?.status === 'needs_human_auth' ? 'captcha' : 'risk'),
            reason: outcome?.reasonCode || outcome?.status || 'read_risk',
            verificationUrl: outcome?.verificationUrl || null,
            severe: outcome?.status === 'needs_human_auth' && !isAuthExpired,
          }).catch((err) => {
            logger?.warn?.('omnimux-social: target-collector post recordReadRisk warning', { error: err?.message })
          })
        }
        if (outcome?.status === 'needs_human_auth' && isAuthExpired) {
          await accountsStore.update(carrier.accountId, { loginState: 'needs_login', lastProbedAt: collectedAt }, { caller: 'ui' }).catch(() => {})
        }
        void notifier?.notifyRiskAlert?.({
          account: carrier.account,
          eventType: isAuthExpired ? 'login_expired' : (outcome?.status === 'needs_human_auth' ? 'captcha_detected' : 'read_risk'),
          reason: outcome?.message || outcome?.reasonCode || 'read_risk',
          verificationUrlPresent: Boolean(outcome?.verificationUrl),
        })?.catch(() => {})
      }
      return {
        ok: false,
        status: outcome?.status || 'failed',
        reasonCode: outcome?.reasonCode || 'no_analytics_payload',
        channel: 'omnimux_social',
        platform: canonicalPlatform,
        carrier: publicCarrier,
        message: redactLogLine(String(outcome?.message || '帖子采集失败')),
        collected_at: collectedAt,
      }
    }
    if (carrier.kind === 'account' && carrier.accountId && typeof riskController?.recordReadSuccess === 'function') {
      await riskController.recordReadSuccess({ accountId: carrier.accountId, exitKey: postExitKey }).catch(() => {})
    }

    return {
      ok: true,
      status: 'ok',
      source: outcome.source || 'local_browser',
      channel: 'omnimux_social',
      platform: canonicalPlatform,
      carrier: publicCarrier,
      data: outcome.data,
      collected_at: collectedAt,
      message: `Collected post data from ${canonicalPlatform}.`,
    }
  }

  return {
    getCapabilities,
    collectProfile,
    collectPost,
  }
}
