import {
  AUTOMATION_ERROR_CODES,
  TIKTOK_WARMUP_ACTIONS,
} from '../../constants.js'
import { SocialError } from '../../errors.js'
import { assertAccountAgentUsable } from '../../accounts/permission.js'
import {
  abortableSleep,
  isEnglishPrintableText,
  normalizeKeywordList,
  randomIntInclusive,
} from '../store-utils.js'

const HUMAN_AUTH_LABELS = [
  'verify to continue',
  'drag the puzzle',
  'fit the puzzle',
  'security check',
  'verify you are human',
  'captcha',
  '滑动验证',
  '拖动滑块',
  '安全验证',
  '点击验证',
]

const LOGIN_REQUIRED_LABELS = [
  'log in to tiktok',
  'sign up for tiktok',
  'use phone / email / username',
  'use phone or email',
  'account was suspended',
  'temporarily blocked',
  '请先登录',
  '登录过期',
  '账号已被封禁',
]

const DEFAULT_PARAMS = Object.freeze({
  browseDurationMinutes: Object.freeze({ min: 15, max: 25 }),
  watchSecondsPerVideo: Object.freeze({ min: 6, max: 16 }),
  commentBrowseDurationSec: Object.freeze({ min: 4, max: 10 }),
  actionWeights: Object.freeze({
    browseFeed: 45,
    searchVideo: 35,
    searchProfile: 20,
  }),
  noKeyProbabilities: Object.freeze({
    likePct: 35,
    collectPct: 10,
    followPct: 5,
    commentBrowsePct: 20,
  }),
  hasKeyProbabilities: Object.freeze({
    likePct: 55,
    collectPct: 25,
    followPct: 12,
    commentBrowsePct: 35,
  }),
  maxActionsPerRun: 30,
  dictId: null,
  keywords: Object.freeze([]),
})

function validateRange(raw, fallback, fieldName, { minAllowed = 0, maxAllowed = 10_000 } = {}) {
  const source = raw === undefined || raw === null ? fallback : raw
  if (!source || typeof source !== 'object') {
    throw new SocialError('invalid-input', `${fieldName} must be an object with min and max`)
  }
  const min = Number(source.min)
  const max = Number(source.max)
  if (!Number.isFinite(min) || !Number.isFinite(max) || min < minAllowed || max > maxAllowed) {
    throw new SocialError(
      'invalid-input',
      `${fieldName} bounds must be finite numbers between ${minAllowed} and ${maxAllowed}`,
      { fieldName, min, max },
    )
  }
  if (min > max) {
    throw new SocialError('invalid-input', `${fieldName}.min (${min}) cannot exceed max (${max})`, {
      fieldName,
      min,
      max,
    })
  }
  return { min, max }
}

function validateProbabilityGroup(raw, fallback, groupName) {
  const source = raw && typeof raw === 'object' ? raw : {}
  const keys = ['likePct', 'collectPct', 'followPct', 'commentBrowsePct']
  const out = {}
  for (const key of keys) {
    const val = source[key] === undefined ? fallback[key] : Number(source[key])
    if (!Number.isFinite(val) || val < 0 || val > 100) {
      throw new SocialError('invalid-input', `${groupName}.${key} must be a number between 0 and 100`, {
        field: `${groupName}.${key}`,
        value: source[key],
      })
    }
    out[key] = val
  }
  return out
}

function validateActionWeights(raw) {
  const source = raw && typeof raw === 'object' ? raw : DEFAULT_PARAMS.actionWeights
  const browseFeed = source.browseFeed === undefined ? DEFAULT_PARAMS.actionWeights.browseFeed : Number(source.browseFeed)
  const searchVideo = source.searchVideo === undefined ? DEFAULT_PARAMS.actionWeights.searchVideo : Number(source.searchVideo)
  const searchProfile =
    source.searchProfile === undefined ? DEFAULT_PARAMS.actionWeights.searchProfile : Number(source.searchProfile)

  for (const [k, v] of [
    ['browseFeed', browseFeed],
    ['searchVideo', searchVideo],
    ['searchProfile', searchProfile],
  ]) {
    if (!Number.isFinite(v) || v < 0 || v > 100) {
      throw new SocialError('invalid-input', `actionWeights.${k} must be between 0 and 100`)
    }
  }
  if (browseFeed + searchVideo + searchProfile <= 0) {
    throw new SocialError('invalid-input', 'At least one actionWeights entry must be greater than 0')
  }
  return { browseFeed, searchVideo, searchProfile }
}

function assertEnglishKeywords(keywords, sourceLabel = 'keywords') {
  for (const kw of keywords) {
    if (!isEnglishPrintableText(kw)) {
      throw new SocialError(
        'invalid-input',
        `关键词仅支持英文可打印字符（${sourceLabel}: "${kw}"）`,
        { errorCode: AUTOMATION_ERROR_CODES.NON_ENGLISH_TEXT, keyword: kw },
      )
    }
  }
}

/**
 * Validate and normalize `tiktok.warmup` script parameters.
 */
export function validateTiktokWarmupParams(rawParams = {}) {
  const input = rawParams && typeof rawParams === 'object' ? rawParams : {}
  const browseDurationMinutes = validateRange(
    input.browseDurationMinutes,
    DEFAULT_PARAMS.browseDurationMinutes,
    'browseDurationMinutes',
    { minAllowed: 1, maxAllowed: 180 },
  )
  const watchSecondsPerVideo = validateRange(
    input.watchSecondsPerVideo,
    DEFAULT_PARAMS.watchSecondsPerVideo,
    'watchSecondsPerVideo',
    { minAllowed: 1, maxAllowed: 120 },
  )
  const commentBrowseDurationSec = validateRange(
    input.commentBrowseDurationSec,
    DEFAULT_PARAMS.commentBrowseDurationSec,
    'commentBrowseDurationSec',
    { minAllowed: 1, maxAllowed: 60 },
  )
  const actionWeights = validateActionWeights(input.actionWeights)
  const noKeyProbabilities = validateProbabilityGroup(
    input.noKeyProbabilities,
    DEFAULT_PARAMS.noKeyProbabilities,
    'noKeyProbabilities',
  )
  const hasKeyProbabilities = validateProbabilityGroup(
    input.hasKeyProbabilities,
    DEFAULT_PARAMS.hasKeyProbabilities,
    'hasKeyProbabilities',
  )
  const maxActionsPerRun =
    input.maxActionsPerRun === undefined ? DEFAULT_PARAMS.maxActionsPerRun : Number(input.maxActionsPerRun)
  if (!Number.isInteger(maxActionsPerRun) || maxActionsPerRun < 1 || maxActionsPerRun > 300) {
    throw new SocialError('invalid-input', 'maxActionsPerRun must be an integer between 1 and 300')
  }

  const dictId = typeof input.dictId === 'string' && input.dictId.trim() ? input.dictId.trim() : null
  const inlineKeywords = normalizeKeywordList(input.keywords ?? [], {
    maxItems: 500,
    fieldName: 'keywords',
  })
  assertEnglishKeywords(inlineKeywords, 'inline')

  const bundleId =
    typeof input.bundleId === 'string' && input.bundleId.trim() ? input.bundleId.trim() : undefined

  return {
    browseDurationMinutes,
    watchSecondsPerVideo,
    commentBrowseDurationSec,
    actionWeights,
    noKeyProbabilities,
    hasKeyProbabilities,
    maxActionsPerRun,
    dictId,
    keywords: inlineKeywords,
    ...(bundleId ? { bundleId } : {}),
  }
}

function detectBlockingScreen(observation) {
  const elements = Array.isArray(observation?.elements) ? observation.elements : []
  const haystacks = elements
    .map((el) => `${el?.label || ''} ${el?.identifier || ''}`.toLowerCase().trim())
    .filter(Boolean)

  for (const text of haystacks) {
    if (HUMAN_AUTH_LABELS.some((marker) => text.includes(marker))) {
      return {
        errorCode: AUTOMATION_ERROR_CODES.CAPTCHA_REQUIRED,
        reason: '检测到平台安全验证或滑块拦截，已暂停等待人工介入（不尝试自动绕过）',
      }
    }
    if (LOGIN_REQUIRED_LABELS.some((marker) => text.includes(marker))) {
      return {
        errorCode: AUTOMATION_ERROR_CODES.HUMAN_AUTH_REQUIRED,
        reason: '检测到账号登录失效或受限拦截，已暂停等待人工接管',
      }
    }
  }
  return null
}

function findElement(observation, patterns, predicate = null) {
  const elements = Array.isArray(observation?.elements) ? observation.elements : []
  for (const el of elements) {
    if (!el || el.enabled === false) continue
    if (typeof predicate === 'function' && !predicate(el)) continue
    const label = String(el.label || '').toLowerCase()
    const ident = String(el.identifier || '').toLowerCase()
    if (patterns.some((re) => re.test(label) || re.test(ident))) {
      return el
    }
  }
  return null
}

async function tapElementOrFallback(deviceDriver, deviceId, observation, patterns, fallbackCoords, { predicate = null } = {}) {
  const match = findElement(observation, patterns, predicate)
  if (match && Number.isInteger(match.index) && observation?.observationId) {
    return deviceDriver.performAction(deviceId, {
      action: 'tap',
      elementIndex: match.index,
      observationId: observation.observationId,
    })
  }
  if (fallbackCoords) {
    return deviceDriver.performAction(deviceId, {
      action: 'tap',
      x: Math.round(fallbackCoords.x),
      y: Math.round(fallbackCoords.y),
    })
  }
  return null
}

function rollChance(pct, rng) {
  if (!pct || pct <= 0) return false
  if (pct >= 100) return true
  const sample = typeof rng === 'function' ? Number(rng()) * 100 : Math.random() * 100
  return sample < pct
}

function chooseWarmupAction(weights, hasKeywords, rng) {
  const feedW = weights.browseFeed
  const videoW = hasKeywords ? weights.searchVideo : 0
  const profileW = hasKeywords ? weights.searchProfile : 0
  const total = feedW + videoW + profileW
  if (total <= 0) return TIKTOK_WARMUP_ACTIONS[0]
  const pick = (typeof rng === 'function' ? Number(rng()) : Math.random()) * total
  if (pick < feedW) return 'browse_feed'
  if (pick < feedW + videoW) return 'search_video'
  return 'search_profile'
}

/**
 * Built-in local TikTok warmup script over mobile WDA device driver (no LLM calls).
 */
export const tiktokWarmupScript = Object.freeze({
  id: 'tiktok.warmup',
  name: 'TikTok 自动养号',
  platform: 'tiktok',
  targetType: 'mobile',
  version: '1.0.0',
  description: '基于本地真机 WDA 的 TikTok 自动养号脚本，支持推荐流浏览、关键词视频/主页检索、独立概率互动与风控中断保护。',
  tags: ['tiktok', 'warmup', 'ios-wda'],
  paramSchema: {
    browseDurationMinutes: { type: 'range', min: 1, max: 180, default: { min: 15, max: 25 } },
    watchSecondsPerVideo: { type: 'range', min: 1, max: 120, default: { min: 6, max: 16 } },
    commentBrowseDurationSec: { type: 'range', min: 1, max: 60, default: { min: 4, max: 10 } },
    actionWeights: { type: 'weights', fields: ['browseFeed', 'searchVideo', 'searchProfile'] },
    noKeyProbabilities: { type: 'probabilities', fields: ['likePct', 'collectPct', 'followPct', 'commentBrowsePct'] },
    hasKeyProbabilities: { type: 'probabilities', fields: ['likePct', 'collectPct', 'followPct', 'commentBrowsePct'] },
    maxActionsPerRun: { type: 'integer', min: 1, max: 300, default: 30 },
    dictId: { type: 'string', optional: true },
    keywords: { type: 'string[]', optional: true },
  },
  validateParams: validateTiktokWarmupParams,

  /**
   * 5-point preflight check: account permission, device health, lease conflicts, risk quotas, and English keywords.
   */
  async preflight(ctx = {}) {
    const {
      account,
      device,
      deviceDriver,
      riskController,
      dictStore,
      params: rawParams,
      caller = 'automation',
    } = ctx

    const checks = []
    let params
    try {
      params = validateTiktokWarmupParams(rawParams)
    } catch (err) {
      checks.push({
        name: 'params',
        ok: false,
        code: err?.code || 'invalid-input',
        errorCode: err?.details?.errorCode || null,
        message: err?.message || '参数校验失败',
      })
      return { ok: false, checks, resolvedKeywords: [] }
    }

    // 1. Account usability & platform matching
    try {
      if (!account?.id) {
        throw new SocialError('invalid-input', '未找到绑定账号信息')
      }
      if (account.platform && account.platform !== 'tiktok') {
        throw new SocialError('invalid-input', `脚本 tiktok.warmup 仅支持 tiktok 账号，当前为 ${account.platform}`)
      }
      if (caller === 'agent') {
        assertAccountAgentUsable(account, 'agent')
      } else if (account.agent_usable === false && caller === 'automation' && ctx.enforceAgentUsable === true) {
        assertAccountAgentUsable(account, 'agent')
      }
      if (account.loginState === 'suspended' || account.loginState === 'expired' || account.loginState === 'needs_login') {
        throw new SocialError('needs-human-auth', '账号当前需要人工登录或已受限', {
          errorCode: AUTOMATION_ERROR_CODES.HUMAN_AUTH_REQUIRED,
        })
      }
      checks.push({ name: 'agent_usable', ok: true, message: '账号授权与登录状态正常' })
    } catch (err) {
      checks.push({
        name: 'agent_usable',
        ok: false,
        code: err?.code || 'account-not-usable',
        errorCode: err?.details?.errorCode || null,
        message: err?.message || '账号不可用于自动化执行',
      })
    }

    // 2. Device health & WDA readiness
    const deviceId = device?.id || account?.deviceId || null
    let health = null
    if (!deviceId) {
      checks.push({
        name: 'device_ready',
        ok: false,
        code: 'device-offline',
        message: '账号尚未绑定真机设备',
      })
    } else if (!deviceDriver || typeof deviceDriver.getHealth !== 'function') {
      checks.push({
        name: 'device_ready',
        ok: false,
        code: 'runtime-unavailable',
        message: 'deviceDriver 未就绪',
      })
    } else {
      try {
        health = await deviceDriver.getHealth(deviceId)
        const ready = Boolean(health?.wdaReady && health?.device?.status === 'ready')
        checks.push({
          name: 'device_ready',
          ok: ready,
          code: ready ? null : health?.device?.status === 'locked' ? 'device-offline' : 'wda-unavailable',
          message: ready
            ? '设备与 WDA 连接就绪'
            : health?.problem || `设备状态为 ${health?.device?.status || 'unknown'}`,
        })
      } catch (err) {
        checks.push({
          name: 'device_ready',
          ok: false,
          code: err?.code || 'device-offline',
          message: err?.message || '检测设备健康状态失败',
        })
      }
    }

    // 3. Device lease mutual exclusion
    if (deviceId && deviceDriver && typeof deviceDriver.getLease === 'function') {
      const lease = deviceDriver.getLease(deviceId)
      if (!lease) {
        checks.push({ name: 'lease_conflict', ok: true, message: '设备当前无冲突租约' })
      } else if (lease.purpose === 'publish' || lease.ownerCaller === 'ui' || lease.purpose === 'automation' || lease.accountId !== account?.id) {
        checks.push({
          name: 'lease_conflict',
          ok: false,
          code: 'device-busy',
          message: `设备当前被账号 ${lease.accountId} (${lease.ownerCaller}/${lease.purpose}) 占用`,
          lease,
        })
      } else {
        checks.push({ name: 'lease_conflict', ok: true, message: '设备租约兼容' })
      }
    } else {
      checks.push({ name: 'lease_conflict', ok: false, code: 'device-offline', message: '无法核对设备租约' })
    }

    // 4. Risk controller preflight
    if (account?.id && riskController && typeof riskController.checkPreflight === 'function') {
      try {
        const gate = await riskController.checkPreflight({ account })
        checks.push({
          name: 'risk_quota',
          ok: Boolean(gate?.allowed),
          code: gate?.allowed ? null : gate?.code || 'risk-blocked',
          message: gate?.allowed ? '风控与限额检查通过' : gate?.reason || '账号处于风控冷却或受限阶段',
        })
      } catch (err) {
        checks.push({
          name: 'risk_quota',
          ok: false,
          code: err?.code || 'risk-blocked',
          message: err?.message || '风控预检失败',
        })
      }
    } else {
      checks.push({ name: 'risk_quota', ok: true, message: '未注入风控控制器，跳过限额校验' })
    }

    // 5. Keyword dictionary & English text check (20008)
    let resolvedKeywords = [...params.keywords]
    try {
      if (params.dictId) {
        if (!dictStore) {
          throw new SocialError('runtime-unavailable', 'dictStore 未初始化，无法加载词库')
        }
        const dict = await dictStore.getById(params.dictId)
        assertEnglishKeywords(dict.keywords || [], `dict:${dict.name}`)
        resolvedKeywords = normalizeKeywordList([...resolvedKeywords, ...(dict.keywords || [])], {
          maxItems: 500,
          fieldName: 'keywords',
        })
      }
      const needsKeywords = params.actionWeights.browseFeed === 0
      if (needsKeywords && resolvedKeywords.length === 0) {
        throw new SocialError('invalid-input', '未配置关键词或词库为空，仅允许推荐流浏览分支')
      }
      checks.push({
        name: 'dict',
        ok: true,
        keywordCount: resolvedKeywords.length,
        message: resolvedKeywords.length > 0 ? `已加载 ${resolvedKeywords.length} 条英文关键词` : '无词库模式，将执行纯推荐流浏览',
      })
    } catch (err) {
      checks.push({
        name: 'dict',
        ok: false,
        code: err?.code || 'invalid-input',
        errorCode: err?.details?.errorCode || null,
        message: err?.message || '词库检查失败',
      })
    }

    return {
      ok: checks.every((c) => c.ok),
      checks,
      resolvedKeywords,
      accountId: account?.id || null,
      deviceId,
      health,
      params,
    }
  },

  /**
   * Execute TikTok warmup directly through local iOS WDA driver without LLM inference.
   */
  async execute(ctx = {}, signal) {
    const {
      account,
      device,
      deviceDriver,
      dictStore,
      params: rawParams,
      log = () => {},
      sleep = abortableSleep,
      rng = Math.random,
      now = () => Date.now(),
    } = ctx

    const params = validateTiktokWarmupParams(rawParams)
    const deviceId = device?.id || account?.deviceId
    if (!deviceId) {
      throw new SocialError('device-offline', '设备未绑定，无法启动 TikTok 养号')
    }
    if (!deviceDriver) {
      throw new SocialError('runtime-unavailable', 'deviceDriver 未就绪')
    }

    let resolvedKeywords = [...params.keywords]
    if (params.dictId && dictStore) {
      const dict = await dictStore.getById(params.dictId)
      assertEnglishKeywords(dict.keywords || [], `dict:${dict.name}`)
      resolvedKeywords = normalizeKeywordList([...resolvedKeywords, ...(dict.keywords || [])], {
        maxItems: 500,
        fieldName: 'keywords',
      })
    }
    if (params.actionWeights.browseFeed === 0 && resolvedKeywords.length === 0) {
      throw new SocialError('invalid-input', '未提供可用关键词且 browseFeed 权重为 0')
    }

    const hasKeywords = resolvedKeywords.length > 0
    const stats = {
      videosWatched: 0,
      likes: 0,
      collects: 0,
      follows: 0,
      commentsOpened: 0,
      searchQueries: [],
      branches: {
        browse_feed: 0,
        search_video: 0,
        search_profile: 0,
      },
    }
    const stepsCompleted = []

    const assertActiveLeaseAndSignal = () => {
      if (signal?.aborted) {
        const err = new SocialError('conflict', '自动化任务已取消', {
          errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
        })
        throw err
      }
      if (typeof deviceDriver.getLease === 'function') {
        const lease = deviceDriver.getLease(deviceId)
        if (lease && (lease.purpose !== 'automation' || lease.accountId !== account.id)) {
          throw new SocialError('device-busy', '设备控制权已被用户界面或更高优先级任务接管，自动化任务已终止', {
            errorCode: AUTOMATION_ERROR_CODES.CANCELLED,
            lease,
          })
        }
      }
    }

    const observeScreen = async () => {
      assertActiveLeaseAndSignal()
      const observation = await deviceDriver.observe(deviceId, { includeImage: false, maxElements: 120 })
      const blocked = detectBlockingScreen(observation)
      if (blocked) {
        log('warn', 'guard', blocked.reason, { errorCode: blocked.errorCode })
        return { observation, blocked }
      }
      return { observation, blocked: null }
    }

    const interactWithCurrentVideo = async (observation, probs, labelPrefix) => {
      const width = observation?.screen?.width || 390
      const height = observation?.screen?.height || 844

      if (rollChance(probs.likePct, rng)) {
        await tapElementOrFallback(
          deviceDriver,
          deviceId,
          observation,
          [/\blike\b|heart|赞/i],
          { x: width * 0.91, y: height * 0.56 },
        )
        stats.likes += 1
        stepsCompleted.push(`${labelPrefix}:like`)
        log('info', 'interact', `${labelPrefix} 触发点赞`)
        await sleep(randomIntInclusive(400, 1100, rng), signal)
      }

      if (rollChance(probs.collectPct, rng)) {
        await tapElementOrFallback(
          deviceDriver,
          deviceId,
          observation,
          [/collect|bookmark|favorite|收藏/i],
          { x: width * 0.91, y: height * 0.72 },
        )
        stats.collects += 1
        stepsCompleted.push(`${labelPrefix}:collect`)
        log('info', 'interact', `${labelPrefix} 触发收藏`)
        await sleep(randomIntInclusive(400, 1100, rng), signal)
      }

      if (rollChance(probs.followPct, rng)) {
        const followEl = findElement(observation, [/\bfollow\b|关注/i])
        if (followEl) {
          await deviceDriver.performAction(deviceId, {
            action: 'tap',
            elementIndex: followEl.index,
            observationId: observation.observationId,
          })
          stats.follows += 1
          stepsCompleted.push(`${labelPrefix}:follow`)
          log('info', 'interact', `${labelPrefix} 触发关注作者`)
          await sleep(randomIntInclusive(400, 1000, rng), signal)
        }
      }

      if (rollChance(probs.commentBrowsePct, rng)) {
        await tapElementOrFallback(
          deviceDriver,
          deviceId,
          observation,
          [/comment|评论/i],
          { x: width * 0.91, y: height * 0.64 },
        )
        stats.commentsOpened += 1
        stepsCompleted.push(`${labelPrefix}:comments`)
        log('info', 'interact', `${labelPrefix} 打开评论区浏览`)
        const commentWaitMs = randomIntInclusive(
          params.commentBrowseDurationSec.min * 1000,
          params.commentBrowseDurationSec.max * 1000,
          rng,
        )
        await sleep(commentWaitMs, signal)
        await deviceDriver.performAction(deviceId, {
          action: 'swipe',
          startX: Math.round(width * 0.5),
          startY: Math.round(height * 0.75),
          endX: Math.round(width * 0.5),
          endY: Math.round(height * 0.45),
          durationMs: 320,
        })
        await sleep(randomIntInclusive(400, 900, rng), signal)
        await tapElementOrFallback(
          deviceDriver,
          deviceId,
          observation,
          [/close|dismiss|关闭/i],
          { x: width * 0.5, y: height * 0.16 },
        )
      }
    }

    assertActiveLeaseAndSignal()
    log('info', 'launch', '正在拉起 TikTok 客户端')
    const launchRes = await deviceDriver.launchPlatformApp(deviceId, 'tiktok', params.bundleId)
    stepsCompleted.push('launch_app')
    await sleep(randomIntInclusive(800, 1800, rng), signal)

    const initialScreen = await observeScreen()
    if (initialScreen.blocked) {
      return {
        status: 'needs_human_auth',
        errorCode: initialScreen.blocked.errorCode,
        errorMessage: initialScreen.blocked.reason,
        stats,
        stepsCompleted,
      }
    }

    const startMs = now()
    const targetDurationMs = randomIntInclusive(
      params.browseDurationMinutes.min * 60_000,
      params.browseDurationMinutes.max * 60_000,
      rng,
    )

    let currentObservation = initialScreen.observation
    let actionCount = 0
    while (actionCount < params.maxActionsPerRun && (actionCount === 0 || now() - startMs < targetDurationMs)) {
      assertActiveLeaseAndSignal()
      actionCount += 1
      const branch = chooseWarmupAction(params.actionWeights, hasKeywords, rng)
      stats.branches[branch] += 1

      const width = currentObservation?.screen?.width || 390
      const height = currentObservation?.screen?.height || 844

      if (branch === 'browse_feed') {
        await deviceDriver.performAction(deviceId, {
          action: 'swipe',
          startX: Math.round(width * 0.5),
          startY: Math.round(height * 0.76),
          endX: Math.round(width * 0.5),
          endY: Math.round(height * 0.24),
          durationMs: 360,
        })
        const watchMs = randomIntInclusive(
          params.watchSecondsPerVideo.min * 1000,
          params.watchSecondsPerVideo.max * 1000,
          rng,
        )
        await sleep(watchMs, signal)
        const nextScreen = await observeScreen()
        if (nextScreen.blocked) {
          return {
            status: 'needs_human_auth',
            errorCode: nextScreen.blocked.errorCode,
            errorMessage: nextScreen.blocked.reason,
            stats,
            stepsCompleted,
          }
        }
        currentObservation = nextScreen.observation
        stats.videosWatched += 1
        stepsCompleted.push('browse_feed:watch')
        await interactWithCurrentVideo(currentObservation, params.noKeyProbabilities, 'browse_feed')
        continue
      }

      // search_video or search_profile branch using English keyword from merged pool
      const keyword = resolvedKeywords[randomIntInclusive(0, resolvedKeywords.length - 1, rng)]
      assertEnglishKeywords([keyword], 'runtime')
      stats.searchQueries.push(keyword)

      await tapElementOrFallback(
        deviceDriver,
        deviceId,
        currentObservation,
        [/search|discover|find|搜索/i],
        { x: width * 0.9, y: height * 0.07 },
      )
      await sleep(randomIntInclusive(500, 1000, rng), signal)

      const searchScreen = await observeScreen()
      if (searchScreen.blocked) {
        return {
          status: 'needs_human_auth',
          errorCode: searchScreen.blocked.errorCode,
          errorMessage: searchScreen.blocked.reason,
          stats,
          stepsCompleted,
        }
      }
      const inputEl = findElement(searchScreen.observation, [/search|input|搜索/i], (el) => Boolean(el.isTextInput))
      if (inputEl && Number.isInteger(inputEl.index) && searchScreen.observation?.observationId) {
        await deviceDriver.performAction(deviceId, {
          action: 'tap',
          elementIndex: inputEl.index,
          observationId: searchScreen.observation.observationId,
        })
      } else {
        await deviceDriver.performAction(deviceId, {
          action: 'tap',
          x: Math.round(width * 0.45),
          y: Math.round(height * 0.07),
        })
      }
      await deviceDriver.performAction(deviceId, { action: 'type', text: keyword })
      await deviceDriver.performAction(deviceId, { action: 'enter' })
      await sleep(randomIntInclusive(900, 1800, rng), signal)

      const resultsScreen = await observeScreen()
      if (resultsScreen.blocked) {
        return {
          status: 'needs_human_auth',
          errorCode: resultsScreen.blocked.errorCode,
          errorMessage: resultsScreen.blocked.reason,
          stats,
          stepsCompleted,
        }
      }

      if (branch === 'search_profile') {
        const usersTab = findElement(resultsScreen.observation, [/users|accounts|用户|账号/i])
        if (usersTab && resultsScreen.observation?.observationId) {
          await deviceDriver.performAction(deviceId, {
            action: 'tap',
            elementIndex: usersTab.index,
            observationId: resultsScreen.observation.observationId,
          })
          await sleep(randomIntInclusive(600, 1100, rng), signal)
        }
        await deviceDriver.performAction(deviceId, {
          action: 'tap',
          x: Math.round(width * 0.35),
          y: Math.round(height * 0.28),
        })
        await sleep(randomIntInclusive(800, 1500, rng), signal)
        const profileScreen = await observeScreen()
        if (profileScreen.blocked) {
          return {
            status: 'needs_human_auth',
            errorCode: profileScreen.blocked.errorCode,
            errorMessage: profileScreen.blocked.reason,
            stats,
            stepsCompleted,
          }
        }
        const followEl = findElement(profileScreen.observation, [/\bfollow\b|关注/i])
        if (followEl && rollChance(params.hasKeyProbabilities.followPct, rng)) {
          await deviceDriver.performAction(deviceId, {
            action: 'tap',
            elementIndex: followEl.index,
            observationId: profileScreen.observation.observationId,
          })
          stats.follows += 1
          stepsCompleted.push('search_profile:follow')
        }
        await deviceDriver.performAction(deviceId, {
          action: 'tap',
          x: Math.round(width * 0.22),
          y: Math.round(height * 0.56),
        })
      } else {
        await deviceDriver.performAction(deviceId, {
          action: 'tap',
          x: Math.round(width * 0.26),
          y: Math.round(height * 0.36),
        })
      }

      const watchMs = randomIntInclusive(
        params.watchSecondsPerVideo.min * 1000,
        params.watchSecondsPerVideo.max * 1000,
        rng,
      )
      await sleep(watchMs, signal)
      const videoScreen = await observeScreen()
      if (videoScreen.blocked) {
        return {
          status: 'needs_human_auth',
          errorCode: videoScreen.blocked.errorCode,
          errorMessage: videoScreen.blocked.reason,
          stats,
          stepsCompleted,
        }
      }
      stats.videosWatched += 1
      stepsCompleted.push(`${branch}:watch`)
      await interactWithCurrentVideo(videoScreen.observation, params.hasKeyProbabilities, branch)

      // Return toward For You feed before next loop iteration
      await tapElementOrFallback(
        deviceDriver,
        deviceId,
        videoScreen.observation,
        [/back|for you|home|返回/i],
        { x: width * 0.08, y: height * 0.07 },
      )
      await sleep(randomIntInclusive(400, 900, rng), signal)
      const backScreen = await observeScreen()
      if (backScreen.blocked) {
        return {
          status: 'needs_human_auth',
          errorCode: backScreen.blocked.errorCode,
          errorMessage: backScreen.blocked.reason,
          stats,
          stepsCompleted,
        }
      }
      currentObservation = backScreen.observation
    }

    log('info', 'done', `TikTok 自动养号完成，共观看 ${stats.videosWatched} 条视频`, {
      launchVia: launchRes?.via || 'wda',
      stats,
    })

    return {
      status: 'succeeded',
      stats,
      stepsCompleted,
      summary: `已观看 ${stats.videosWatched} 条视频，点赞 ${stats.likes}，收藏 ${stats.collects}，关注 ${stats.follows}，评论区浏览 ${stats.commentsOpened}`,
    }
  },
})
