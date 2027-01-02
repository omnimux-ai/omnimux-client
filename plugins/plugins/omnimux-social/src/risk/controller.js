import { randomUUID } from 'node:crypto'
import {
  EXIT_IP_CIRCUIT_BREAKER_MS,
  RECOVERY_PROBE_TARGET,
  RISK_PRESETS,
  RISK_PRESET_IDS,
  RISK_STAGES,
  RISK_STAGE_QUOTAS,
  STEPPED_BACKOFF_MS,
} from '../constants.js'
import { sanitizePlatformVerificationUrl } from '../accounts/profile-url.js'
import { evaluateMatrixConsistency } from '../engine/consistency.js'
import { SocialError } from '../errors.js'
import { readJsonFile, writeJsonFileAtomic } from '../storage/json-file.js'

const STAGE_SET = new Set(RISK_STAGES)
const PRESET_SET = new Set(RISK_PRESET_IDS)
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000
const MAX_AUDIT_LOG = 200

function defaultState() {
  return {
    version: 1,
    activePreset: 'balanced',
    accounts: {},
    exitIpBreakers: {},
    auditLog: [],
  }
}

function normalizePresetId(raw) {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return PRESET_SET.has(s) ? s : 'balanced'
}

function getQuotasForPreset(presetId) {
  return RISK_PRESETS[normalizePresetId(presetId)] || RISK_STAGE_QUOTAS
}

function defaultAccountRisk(stage = 'active', nowMs = Date.now()) {
  const safeStage = STAGE_SET.has(stage) ? stage : 'active'
  return {
    stage: safeStage,
    consecutiveFailures: 0,
    failureCount: 0,
    writesTimestamps: [],
    lastWriteAt: null,
    cooldownUntil: null,
    readCooldownUntil: null,
    readConsecutiveFailures: 0,
    verificationUrl: null,
    verificationRecordedAt: null,
    recoveryProbesPassed: 0,
    recoveryProbesRequired: RECOVERY_PROBE_TARGET,
    lastFailureReason: null,
    override: null,
    updatedAt: new Date(nowMs).toISOString(),
  }
}

/**
 * Derive a stable exit key so accounts sharing an exit IP are serialized and protected together.
 * Checks live/checked exit IP fields (`proxy.last_ip`, `proxy.last_exit_ip`, `proxy.lastCheck.ip`)
 * and resolves proxy references from either `account.proxyId` or `profile.proxy_id`.
 * @param {{ account?: object, proxy?: object | null, profile?: object | null, exitIp?: string | null }} input
 * @returns {string}
 */
export function resolveExitKey({ account, proxy, profile, device, exitIp } = {}) {
  if (account?.runtimeKind === 'device') {
    const cleanTag = typeof device?.exitTag === 'string' && device.exitTag.trim() ? device.exitTag.trim() : null
    if (cleanTag) return `exit:${cleanTag}`
    if (device?.id || account?.deviceId) return `device:${device?.id || account.deviceId}`
  }
  const effectiveProxy = proxy || (profile?.proxy && typeof profile.proxy === 'object' ? profile.proxy : null)
  const cleanIp =
    (typeof exitIp === 'string' && exitIp.trim()) ||
    (typeof effectiveProxy?.last_ip === 'string' && effectiveProxy.last_ip.trim()) ||
    (typeof effectiveProxy?.last_exit_ip === 'string' && effectiveProxy.last_exit_ip.trim()) ||
    (typeof effectiveProxy?.lastCheck?.ip === 'string' && effectiveProxy.lastCheck.ip.trim()) ||
    null
  if (cleanIp) return `ip:${cleanIp}`
  if (effectiveProxy?.id) return `proxy:${effectiveProxy.id}`
  const effectiveProxyId = account?.proxyId || profile?.proxy_id || profile?.proxy?.id || null
  if (effectiveProxyId) return `proxy:${effectiveProxyId}`
  if (effectiveProxy?.host) return `host:${effectiveProxy.host}:${effectiveProxy.port || ''}`
  return 'direct:local'
}

/**
 * Dynamic cross-account risk governor:
 * - Stage write quotas (`new`, `warming`, `active`, `cooling`, `restricted`)
 * - Per-exit-IP write concurrency lock
 * - 900s exit-IP circuit breaker across accounts sharing an exit IP
 * - Stepped backoff (`1m -> 5m -> 15m -> 60m`)
 * - `0/3 -> 3/3` read-only recovery probes before lifting restriction/cooling
 * - UI-Only audit-logged `manualOverride` (`confirm: true` + non-empty `reason`)
 *
 * @param {{ paths: { riskStateFile: string }, now?: () => number, logger?: object }} opts
 */
export function createRiskController(opts) {
  const filePath = opts.paths.riskStateFile
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now()
  const activeLocks = new Map()
  let stateCache = null
  let loadPromise = null
  let persistChain = Promise.resolve()

  async function loadState() {
    if (stateCache) return stateCache
    if (!loadPromise) {
      loadPromise = readJsonFile(filePath, null)
        .then((raw) => {
          if (raw && typeof raw === 'object') {
            stateCache = {
              version: 1,
              activePreset: normalizePresetId(raw.activePreset),
              accounts: raw.accounts && typeof raw.accounts === 'object' ? { ...raw.accounts } : {},
              exitIpBreakers: raw.exitIpBreakers && typeof raw.exitIpBreakers === 'object' ? { ...raw.exitIpBreakers } : {},
              auditLog: Array.isArray(raw.auditLog) ? [...raw.auditLog] : [],
            }
          } else {
            stateCache = defaultState()
          }
          return stateCache
        })
        .finally(() => {
          loadPromise = null
        })
    }
    return loadPromise
  }

  async function saveState(state) {
    stateCache = state
    const snapshot = structuredClone(state)
    const writeNext = () => writeJsonFileAtomic(filePath, snapshot, 0o600)
    persistChain = persistChain.then(writeNext, (prevErr) => {
      opts.logger?.warn?.('omnimux-social: recovering risk save chain after previous error', {
        error: prevErr instanceof Error ? prevErr.message : String(prevErr),
      })
      return writeNext()
    })
    await persistChain
  }

  function appendAudit(state, entry) {
    state.auditLog.unshift({
      id: `ra_${randomUUID().slice(0, 12)}`,
      at: new Date(now()).toISOString(),
      ...entry,
    })
    if (state.auditLog.length > MAX_AUDIT_LOG) {
      state.auditLog.length = MAX_AUDIT_LOG
    }
  }

  function ensureAccountEntry(state, accountId, defaultStage = 'active') {
    if (!state.accounts[accountId]) {
      state.accounts[accountId] = defaultAccountRisk(defaultStage, now())
    }
    return state.accounts[accountId]
  }

  function pruneExpiredState(state, nowMs) {
    for (const [key, breaker] of Object.entries(state.exitIpBreakers)) {
      if (!breaker) {
        delete state.exitIpBreakers[key]
        continue
      }
      const openUntil = Number(breaker.openUntil || 0)
      const lastFailureAt = Number(breaker.lastFailureAt || 0)
      if (openUntil > 0 && openUntil <= nowMs) {
        delete state.exitIpBreakers[key]
      } else if (openUntil === 0 && nowMs - lastFailureAt >= EXIT_IP_CIRCUIT_BREAKER_MS) {
        delete state.exitIpBreakers[key]
      }
    }
    for (const entry of Object.values(state.accounts)) {
      if (!entry) continue
      entry.writesTimestamps = Array.isArray(entry.writesTimestamps)
        ? entry.writesTimestamps.filter((ts) => Number.isFinite(ts) && nowMs - ts < DAY_MS)
        : []
      if (entry.cooldownUntil != null && Number(entry.cooldownUntil) <= nowMs) {
        entry.cooldownUntil = null
      }
      if (entry.readCooldownUntil != null && Number(entry.readCooldownUntil) <= nowMs) {
        entry.readCooldownUntil = null
      }
      if (entry.verificationUrl) {
        const hasActiveRestriction =
          entry.stage === 'restricted' ||
          (entry.cooldownUntil != null && Number(entry.cooldownUntil) > nowMs) ||
          (entry.readCooldownUntil != null && Number(entry.readCooldownUntil) > nowMs)
        const recordedMs = entry.verificationRecordedAt ? Date.parse(entry.verificationRecordedAt) : 0
        if (!hasActiveRestriction && (!recordedMs || nowMs - recordedMs >= DAY_MS)) {
          entry.verificationUrl = null
          entry.verificationRecordedAt = null
        }
      }
    }
  }

  function evaluateAccountGate(state, { accountId, defaultStage = 'active', exitKey, checkLock = true }) {
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = ensureAccountEntry(state, accountId, defaultStage)
    const stageQuotas = getQuotasForPreset(state.activePreset)
    const quota = stageQuotas[entry.stage] || stageQuotas.active
    const writesLastHour = entry.writesTimestamps.filter((ts) => nowMs - ts < HOUR_MS).length
    const writesLastDay = entry.writesTimestamps.length

    if (entry.stage === 'restricted') {
      return {
        allowed: false,
        code: 'risk-blocked',
        reason: `Account "${accountId}" is restricted (${entry.recoveryProbesPassed}/${entry.recoveryProbesRequired} recovery probes passed)`,
        entry,
      }
    }

    if (entry.cooldownUntil && entry.cooldownUntil > nowMs) {
      const retryAfterMs = entry.cooldownUntil - nowMs
      return {
        allowed: false,
        code: 'risk-blocked',
        reason: `Account "${accountId}" is cooling down for ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
        entry,
      }
    }

    const breaker = exitKey ? state.exitIpBreakers[exitKey] : null
    if (breaker && breaker.openUntil > nowMs) {
      const retryAfterMs = breaker.openUntil - nowMs
      return {
        allowed: false,
        code: 'circuit-open',
        reason: `Exit IP circuit breaker (${exitKey}) is open for ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
        breaker,
        entry,
      }
    }

    if (writesLastHour >= quota.maxWritesPerHour || writesLastDay >= quota.maxWritesPerDay) {
      return {
        allowed: false,
        code: 'quota-exceeded',
        reason: `Account "${accountId}" reached stage "${entry.stage}" quota (${writesLastHour}/${quota.maxWritesPerHour} per hour, ${writesLastDay}/${quota.maxWritesPerDay} per day)`,
        entry,
      }
    }

    if (entry.lastWriteAt && quota.minIntervalMs > 0 && nowMs - entry.lastWriteAt < quota.minIntervalMs) {
      const retryAfterMs = quota.minIntervalMs - (nowMs - entry.lastWriteAt)
      return {
        allowed: false,
        code: 'quota-exceeded',
        reason: `Account "${accountId}" minimum write spacing requires waiting ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
        entry,
      }
    }

    if (checkLock && exitKey && activeLocks.has(exitKey)) {
      const holder = activeLocks.get(exitKey)
      return {
        allowed: false,
        code: 'exit-ip-busy',
        reason: `Exit key "${exitKey}" is locked by active publish task "${holder.taskId}"`,
        holder,
        entry,
      }
    }

    return {
      allowed: true,
      writesLastHour,
      writesLastDay,
      quota,
      entry,
    }
  }

  /**
   * Non-mutating check used during preflight and overview reporting.
   */
  async function checkPreflight({ account, exitKey }) {
    if (!account?.id) throw new SocialError('invalid-input', 'account.id is required')
    const state = await loadState()
    const key = exitKey || resolveExitKey({ account })
    return evaluateAccountGate(state, {
      accountId: account.id,
      defaultStage: account.riskStage || 'active',
      exitKey: key,
      checkLock: true,
    })
  }

  /**
   * Acquire exclusive exit-IP write concurrency lock and enforce quotas/circuit breaker.
   * Caller MUST invoke `release()` inside `try / finally`.
   */
  async function acquireWriteSlot({ account, taskId, exitKey }) {
    if (!account?.id) throw new SocialError('invalid-input', 'account.id is required')
    const state = await loadState()
    const key = exitKey || resolveExitKey({ account })
    const gate = evaluateAccountGate(state, {
      accountId: account.id,
      defaultStage: account.riskStage || 'active',
      exitKey: key,
      checkLock: true,
    })

    if (!gate.allowed) {
      throw new SocialError(gate.code, gate.reason, {
        accountId: account.id,
        exitKey: key,
        stage: gate.entry?.stage,
        retryAfterMs: gate.retryAfterMs ?? null,
      })
    }

    const acquiredAt = now()
    activeLocks.set(key, {
      accountId: account.id,
      taskId: taskId || `write_${acquiredAt}`,
      exitKey: key,
      acquiredAt,
    })

    let released = false
    return {
      exitKey: key,
      release() {
        if (released) return
        released = true
        const current = activeLocks.get(key)
        if (current && current.accountId === account.id && current.acquiredAt === acquiredAt) {
          activeLocks.delete(key)
        }
      },
    }
  }

  async function recordWriteSuccess({ accountId, exitKey, detail }) {
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = ensureAccountEntry(state, accountId)
    entry.writesTimestamps.push(nowMs)
    entry.lastWriteAt = nowMs
    entry.consecutiveFailures = 0
    entry.readConsecutiveFailures = 0
    entry.readCooldownUntil = null
    entry.verificationUrl = null
    entry.verificationRecordedAt = null
    entry.lastFailureReason = null
    entry.updatedAt = new Date(nowMs).toISOString()
    if (exitKey && state.exitIpBreakers[exitKey]) {
      delete state.exitIpBreakers[exitKey]
    }
    appendAudit(state, {
      type: 'write_success',
      caller: 'system',
      accountId,
      exitKey: exitKey || null,
      stage: entry.stage,
      reason: detail || 'publish_succeeded',
    })
    await saveState(state)
    return structuredClone(entry)
  }

  async function recordWriteFailure({ accountId, exitKey, reason = 'write_failed', severe = false }) {
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = ensureAccountEntry(state, accountId)

    // Count failure attempt toward rate budget only when a submission attempt ran, then apply backoff.
    entry.writesTimestamps.push(nowMs)
    entry.lastWriteAt = nowMs
    entry.consecutiveFailures += 1
    entry.failureCount += 1
    entry.recoveryProbesPassed = 0
    entry.lastFailureReason = String(reason || 'write_failed')

    const backoffIdx = Math.min(entry.consecutiveFailures - 1, STEPPED_BACKOFF_MS.length - 1)
    const backoffMs = STEPPED_BACKOFF_MS[backoffIdx]
    entry.cooldownUntil = nowMs + backoffMs

    if (severe || entry.consecutiveFailures >= 3) {
      entry.stage = 'restricted'
    } else if (entry.stage === 'active' || entry.stage === 'warming' || entry.stage === 'new') {
      entry.stage = 'cooling'
    }
    entry.updatedAt = new Date(nowMs).toISOString()

    // Track per-exit-IP circuit breaker across all accounts sharing that exit IP.
    let breakerOpened = false
    if (exitKey) {
      const prev = state.exitIpBreakers[exitKey] || {
        exitKey,
        consecutiveFailures: 0,
        failedAccountIds: [],
        openedAt: null,
        openUntil: 0,
        reason: null,
      }
      const nextCount = Number(prev.consecutiveFailures || 0) + 1
      const accountSet = new Set([...(Array.isArray(prev.failedAccountIds) ? prev.failedAccountIds : []), accountId])
      const shouldOpen = severe || nextCount >= 2
      state.exitIpBreakers[exitKey] = {
        exitKey,
        consecutiveFailures: nextCount,
        failedAccountIds: [...accountSet],
        lastFailureAt: nowMs,
        openedAt: shouldOpen ? new Date(nowMs).toISOString() : prev.openedAt,
        openUntil: shouldOpen ? nowMs + EXIT_IP_CIRCUIT_BREAKER_MS : prev.openUntil || 0,
        reason: entry.lastFailureReason,
      }
      breakerOpened = shouldOpen
    }

    appendAudit(state, {
      type: breakerOpened ? 'circuit_breaker_opened' : 'write_failure_backoff',
      caller: 'system',
      accountId,
      exitKey: exitKey || null,
      stage: entry.stage,
      reason: entry.lastFailureReason,
      detail: { backoffMs, consecutiveFailures: entry.consecutiveFailures, breakerOpened },
    })
    await saveState(state)
    return structuredClone(entry)
  }

  /**
   * Non-mutating check for read/analytics/target collection calls.
   * Blocks restricted accounts, open exit-IP breakers, active write cooldowns, and read cooldowns.
   */
  async function checkReadPreflight({ account, exitKey }) {
    if (!account?.id) throw new SocialError('invalid-input', 'account.id is required')
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const key = exitKey || resolveExitKey({ account })
    const entry = ensureAccountEntry(state, account.id, account.riskStage || 'active')

    if (entry.stage === 'restricted') {
      return {
        allowed: false,
        code: 'risk-blocked',
        reason: `Account "${account.id}" is restricted (${entry.recoveryProbesPassed}/${entry.recoveryProbesRequired} recovery probes passed)`,
        entry,
      }
    }

    const breaker = key ? state.exitIpBreakers[key] : null
    if (breaker && breaker.openUntil > nowMs) {
      const retryAfterMs = breaker.openUntil - nowMs
      return {
        allowed: false,
        code: 'circuit-open',
        reason: `Exit IP circuit breaker (${key}) is open for ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
        breaker,
        entry,
      }
    }

    if (entry.cooldownUntil && entry.cooldownUntil > nowMs) {
      const retryAfterMs = entry.cooldownUntil - nowMs
      return {
        allowed: false,
        code: 'risk-blocked',
        reason: `Account "${account.id}" is cooling down for ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
        entry,
      }
    }

    if (entry.readCooldownUntil && entry.readCooldownUntil > nowMs) {
      const retryAfterMs = entry.readCooldownUntil - nowMs
      return {
        allowed: false,
        code: 'risk-blocked',
        reason: `Account "${account.id}" read collection is cooling down for ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
        entry,
      }
    }

    return { allowed: true, entry }
  }

  async function recordReadRisk({
    accountId,
    platform = '',
    exitKey = null,
    category = 'risk',
    reason = 'read_risk',
    verificationUrl = null,
    severe = false,
  }) {
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = ensureAccountEntry(state, accountId)
    const safeUrl = platform ? sanitizePlatformVerificationUrl(platform, verificationUrl) : null

    entry.readConsecutiveFailures = Number(entry.readConsecutiveFailures || 0) + 1
    const backoffIdx = Math.min(entry.readConsecutiveFailures - 1, STEPPED_BACKOFF_MS.length - 1)
    const backoffMs = STEPPED_BACKOFF_MS[backoffIdx]
    entry.readCooldownUntil = Math.max(Number(entry.readCooldownUntil || 0), nowMs + backoffMs)
    entry.lastFailureReason = String(reason || 'read_risk').slice(0, 240)
    if (safeUrl) {
      entry.verificationUrl = safeUrl
      entry.verificationRecordedAt = new Date(nowMs).toISOString()
    }

    let breakerOpened = false
    const isSevere = severe === true || category === 'captcha'
    if (isSevere) {
      entry.cooldownUntil = Math.max(Number(entry.cooldownUntil || 0), entry.readCooldownUntil)
      entry.consecutiveFailures = Number(entry.consecutiveFailures || 0) + 1
      entry.failureCount = Number(entry.failureCount || 0) + 1
      entry.recoveryProbesPassed = 0
      if (entry.consecutiveFailures >= 2) {
        entry.stage = 'restricted'
      } else if (entry.stage === 'active' || entry.stage === 'warming' || entry.stage === 'new') {
        entry.stage = 'cooling'
      }
    }

    if (exitKey && (isSevere || category === 'risk')) {
      const prev = state.exitIpBreakers[exitKey] || {
        exitKey,
        consecutiveFailures: 0,
        failedAccountIds: [],
        openedAt: null,
        openUntil: 0,
        reason: null,
      }
      const nextCount = Number(prev.consecutiveFailures || 0) + 1
      const accountSet = new Set([...(Array.isArray(prev.failedAccountIds) ? prev.failedAccountIds : []), accountId])
      const shouldOpen = isSevere || nextCount >= 2
      state.exitIpBreakers[exitKey] = {
        exitKey,
        consecutiveFailures: nextCount,
        failedAccountIds: [...accountSet],
        lastFailureAt: nowMs,
        openedAt: shouldOpen ? new Date(nowMs).toISOString() : prev.openedAt,
        openUntil: shouldOpen ? nowMs + EXIT_IP_CIRCUIT_BREAKER_MS : prev.openUntil || 0,
        reason: entry.lastFailureReason,
      }
      breakerOpened = shouldOpen
    }

    entry.updatedAt = new Date(nowMs).toISOString()
    appendAudit(state, {
      type: category === 'captcha' ? 'captcha_detected' : 'read_risk_backoff',
      caller: 'system',
      accountId,
      exitKey: exitKey || null,
      stage: entry.stage,
      reason: entry.lastFailureReason,
      detail: { backoffMs, readConsecutiveFailures: entry.readConsecutiveFailures, breakerOpened, hasVerificationUrl: Boolean(safeUrl) },
    })
    await saveState(state)
    return { risk: structuredClone(entry), breakerOpened }
  }

  async function recordReadSuccess({ accountId, exitKey = null }) {
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = state.accounts[accountId]
    if (!entry) return null
    const changed = Boolean(
      entry.readConsecutiveFailures ||
      entry.readCooldownUntil ||
      (entry.stage !== 'restricted' && entry.verificationUrl),
    )
    if (!changed) return structuredClone(entry)
    void exitKey
    entry.readConsecutiveFailures = 0
    entry.readCooldownUntil = null
    if (entry.stage !== 'restricted') {
      entry.verificationUrl = null
      entry.verificationRecordedAt = null
    }
    entry.updatedAt = new Date(nowMs).toISOString()
    await saveState(state)
    return structuredClone(entry)
  }

  async function recordVerificationRequired({
    accountId,
    platform = '',
    exitKey = null,
    reason = 'needs_human_auth',
    verificationUrl = null,
  }) {
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = ensureAccountEntry(state, accountId)
    const safeUrl = platform ? sanitizePlatformVerificationUrl(platform, verificationUrl) : null
    if (safeUrl) {
      entry.verificationUrl = safeUrl
      entry.verificationRecordedAt = new Date(nowMs).toISOString()
    }
    entry.lastFailureReason = String(reason || 'needs_human_auth').slice(0, 240)
    entry.updatedAt = new Date(nowMs).toISOString()
    appendAudit(state, {
      type: 'verification_required',
      caller: 'system',
      accountId,
      exitKey: exitKey || null,
      stage: entry.stage,
      reason: entry.lastFailureReason,
      detail: { hasVerificationUrl: Boolean(safeUrl) },
    })
    await saveState(state)
    return structuredClone(entry)
  }

  async function getVerificationUrl(accountId, platform = '') {
    if (!accountId) return null
    const state = await loadState()
    pruneExpiredState(state, now())
    const entry = state.accounts[accountId]
    if (!entry?.verificationUrl) return null
    return platform ? sanitizePlatformVerificationUrl(platform, entry.verificationUrl) : entry.verificationUrl
  }

  /**
   * Execute one read-only recovery probe (no write actions permitted).
   * After 3 consecutive passes (`0/3 -> 3/3`), promotes `restricted -> warming` or `cooling -> active`.
   */
  async function runRecoveryProbe({ accountId, probeFn, caller = 'ui' }) {
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    if (typeof probeFn !== 'function') {
      throw new SocialError('invalid-input', 'Read-only probeFn is required')
    }
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = ensureAccountEntry(state, accountId)

    const result = await probeFn()
    const probeOk = Boolean(result && result.ok !== false && result.healthy !== false && result.loginState !== 'suspended' && result.loginState !== 'expired' && result.loginState !== 'needs_login')

    if (!probeOk) {
      entry.recoveryProbesPassed = 0
      entry.updatedAt = new Date(nowMs).toISOString()
      appendAudit(state, {
        type: 'recovery_probe_failed',
        caller,
        accountId,
        stage: entry.stage,
        reason: result?.reason || result?.loginState || 'probe_unhealthy',
      })
      await saveState(state)
      return { ok: false, restored: false, risk: structuredClone(entry), probe: result }
    }

    entry.recoveryProbesPassed = Math.min(entry.recoveryProbesRequired, entry.recoveryProbesPassed + 1)
    let restored = false
    if (entry.recoveryProbesPassed >= entry.recoveryProbesRequired && (entry.stage === 'restricted' || entry.stage === 'cooling')) {
      const nextStage = entry.stage === 'restricted' ? 'warming' : 'active'
      entry.stage = nextStage
      entry.cooldownUntil = null
      entry.readCooldownUntil = null
      entry.readConsecutiveFailures = 0
      entry.verificationUrl = null
      entry.verificationRecordedAt = null
      entry.consecutiveFailures = 0
      entry.lastFailureReason = null
      restored = true
    }
    entry.updatedAt = new Date(nowMs).toISOString()

    appendAudit(state, {
      type: restored ? 'recovery_restored' : 'recovery_probe_passed',
      caller,
      accountId,
      stage: entry.stage,
      reason: `${entry.recoveryProbesPassed}/${entry.recoveryProbesRequired}`,
    })
    await saveState(state)
    return { ok: true, restored, risk: structuredClone(entry), probe: result }
  }

  async function setStage({ accountId, stage, caller = 'agent' }) {
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    if (!STAGE_SET.has(stage)) {
      throw new SocialError('invalid-input', `Invalid risk stage "${stage}"`)
    }
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const entry = ensureAccountEntry(state, accountId)
    if (entry.stage === 'restricted' && stage !== 'restricted') {
      throw new SocialError(
        'risk-blocked',
        'Restricted accounts must complete 3/3 read-only recovery probes or use UI-Only manualOverride with an audit reason',
      )
    }
    if ((entry.stage === 'cooling' && stage !== 'cooling') || (entry.cooldownUntil && entry.cooldownUntil > nowMs)) {
      throw new SocialError(
        'risk-blocked',
        'Cooling or backoff-locked accounts cannot bypass stepped backoff via setStage; wait for cooldown, pass 3/3 recovery probes, or use UI-Only manualOverride',
      )
    }
    const prevStage = entry.stage
    entry.stage = stage
    entry.updatedAt = new Date(nowMs).toISOString()
    appendAudit(state, {
      type: 'stage_changed',
      caller,
      accountId,
      stage,
      reason: `changed from ${prevStage} to ${stage}`,
    })
    await saveState(state)
    return structuredClone(entry)
  }

  /**
   * UI-Only manual override requiring `caller === 'ui'`, `confirm: true`, and non-empty audit `reason`.
   */
  async function manualOverride(
    { accountId, stage = 'active', reason, confirm, exitKey, clearExitBreaker = true },
    { caller = 'agent' } = {},
  ) {
    if (caller !== 'ui') {
      throw new SocialError(
        'permission-denied',
        'manualOverride is restricted to direct owner UI actions and cannot be called by AI or background agents',
      )
    }
    if (confirm !== true) {
      throw new SocialError('confirmation-required', 'manualOverride requires explicit confirm: true')
    }
    const cleanReason = typeof reason === 'string' ? reason.trim() : ''
    if (!cleanReason) {
      throw new SocialError('invalid-input', 'A non-empty audit reason is required for manualOverride')
    }
    if (!accountId) throw new SocialError('invalid-input', 'accountId is required')
    if (!STAGE_SET.has(stage) || stage === 'restricted') {
      throw new SocialError('invalid-input', `manualOverride target stage must be one of: new, warming, active, cooling`)
    }

    const state = await loadState()
    const nowMs = now()
    const entry = ensureAccountEntry(state, accountId)
    const previousStage = entry.stage
    entry.stage = stage
    entry.cooldownUntil = null
    entry.readCooldownUntil = null
    entry.readConsecutiveFailures = 0
    entry.verificationUrl = null
    entry.verificationRecordedAt = null
    entry.consecutiveFailures = 0
    entry.recoveryProbesPassed = 0
    entry.lastFailureReason = null
    entry.override = {
      active: true,
      previousStage,
      stage,
      reason: cleanReason,
      by: 'ui-owner',
      at: new Date(nowMs).toISOString(),
    }
    entry.updatedAt = entry.override.at

    if (clearExitBreaker && exitKey && state.exitIpBreakers[exitKey]) {
      delete state.exitIpBreakers[exitKey]
    }

    appendAudit(state, {
      type: 'manual_override',
      caller: 'ui',
      accountId,
      exitKey: exitKey || null,
      stage,
      reason: cleanReason,
      detail: { previousStage, clearExitBreaker: Boolean(clearExitBreaker) },
    })
    await saveState(state)
    return structuredClone(entry)
  }

  async function clearExitLock({ exitKey, caller = 'ui' }) {
    if (!exitKey) throw new SocialError('invalid-input', 'exitKey is required')
    const existed = activeLocks.delete(exitKey)
    const state = await loadState()
    appendAudit(state, {
      type: 'clear_exit_lock',
      caller,
      exitKey,
      reason: existed ? 'manual_lock_release' : 'lock_not_present',
    })
    await saveState(state)
    return { ok: true, exitKey, released: existed }
  }

  async function applyPreset({ preset, caller = 'ui' } = {}) {
    const clean = typeof preset === 'string' ? preset.trim().toLowerCase() : ''
    if (!PRESET_SET.has(clean)) {
      throw new SocialError('invalid-input', `Unknown risk preset "${preset}". Expected one of: ${RISK_PRESET_IDS.join(', ')}`)
    }
    const state = await loadState()
    const previousPreset = normalizePresetId(state.activePreset)
    state.activePreset = clean
    appendAudit(state, {
      type: 'preset_changed',
      caller,
      reason: `${previousPreset} -> ${clean}`,
      detail: { previousPreset, preset: clean },
    })
    await saveState(state)
    const quotas = getQuotasForPreset(clean)
    return {
      ok: true,
      activePreset: clean,
      activeQuota: {
        maxWritesPerHour: quotas.active.maxWritesPerHour,
        maxWritesPerDay: quotas.active.maxWritesPerDay,
        minIntervalMs: quotas.active.minIntervalMs,
      },
    }
  }

  async function recordAuditEvent({ type, caller = 'ui', accountId = null, exitKey = null, stage = null, reason = '', detail = null } = {}) {
    const state = await loadState()
    appendAudit(state, {
      type: type || 'audit_event',
      caller,
      accountId,
      exitKey,
      stage,
      reason: String(reason || ''),
      ...(detail ? { detail } : {}),
    })
    await saveState(state)
    return { ok: true }
  }

  async function getOverview({ accounts = [], proxies = [], profiles = [], devices = [], hostPlatform = process.platform } = {}) {
    const state = await loadState()
    const nowMs = now()
    pruneExpiredState(state, nowMs)
    const activePreset = normalizePresetId(state.activePreset)
    const stageQuotas = getQuotasForPreset(activePreset)
    const proxyById = new Map(proxies.map((p) => [p.id, p]))
    const profileById = new Map(profiles.map((pr) => [pr.id, pr]))
    const deviceById = new Map(devices.map((d) => [d.id, d]))
    const localAccounts = (Array.isArray(accounts) ? accounts : []).filter((acc) => acc && acc.runtimeKind !== 'official_api')
    const matrix = evaluateMatrixConsistency({ accounts: localAccounts, profiles, proxies, devices, hostPlatform })
    const consistencyById = new Map(matrix.results.map((r) => [r.accountId, r]))

    const accountRisks = localAccounts.map((acc) => {
      const profile = acc.profileId ? profileById.get(acc.profileId) || null : null
      const device = acc.deviceId ? deviceById.get(acc.deviceId) || null : null
      const effectiveProxyId = acc.proxyId || profile?.proxy_id || profile?.proxy?.id || null
      const proxy = effectiveProxyId ? proxyById.get(effectiveProxyId) || profile?.proxy || null : profile?.proxy || null
      const exitKey = resolveExitKey({ account: acc, proxy, profile, device })
      const entry = state.accounts[acc.id] || defaultAccountRisk(acc.riskStage || 'active', nowMs)
      const quota = stageQuotas[entry.stage] || stageQuotas.active
      const writesLastHour = entry.writesTimestamps.filter((ts) => nowMs - ts < HOUR_MS).length
      const writesLastDay = entry.writesTimestamps.length
      const breaker = state.exitIpBreakers[exitKey] || null
      const consistency = consistencyById.get(acc.id) || null
      return {
        accountId: acc.id,
        handle: acc.handle,
        platform: acc.platform,
        profileId: acc.profileId || null,
        proxyId: effectiveProxyId,
        exitKey,
        exitIp: consistency?.exitIp || proxy?.last_ip || null,
        exitCountry: consistency?.exitCountry || proxy?.last_country || null,
        ipPurity: consistency?.ipPurity || null,
        alignable: Boolean(consistency?.alignable),
        strictExitIpLock: Boolean(acc.strictExitIpLock),
        boundExitIp: acc.boundExitIp || null,
        boundExitIpAt: acc.boundExitIpAt || null,
        consistency,
        stage: entry.stage,
        quota: {
          maxWritesPerHour: quota.maxWritesPerHour,
          maxWritesPerDay: quota.maxWritesPerDay,
          minIntervalMs: Number.isFinite(quota.minIntervalMs) ? quota.minIntervalMs : null,
          writesLastHour,
          writesLastDay,
        },
        consecutiveFailures: entry.consecutiveFailures,
        failureCount: entry.failureCount,
        cooldownUntil: entry.cooldownUntil ? new Date(entry.cooldownUntil).toISOString() : null,
        readCooldownUntil: entry.readCooldownUntil ? new Date(entry.readCooldownUntil).toISOString() : null,
        verificationUrl: entry.verificationUrl
          ? sanitizePlatformVerificationUrl(acc.platform, entry.verificationUrl)
          : null,
        recoveryProbesPassed: entry.recoveryProbesPassed,
        recoveryProbesRequired: entry.recoveryProbesRequired,
        lastFailureReason: entry.lastFailureReason,
        override: entry.override,
        exitBreakerOpen: Boolean(breaker && breaker.openUntil > nowMs),
        exitBreakerUntil: breaker && breaker.openUntil > nowMs ? new Date(breaker.openUntil).toISOString() : null,
        updatedAt: entry.updatedAt,
      }
    })

    const activeBreakers = Object.values(state.exitIpBreakers)
      .filter((b) => b && b.openUntil > nowMs)
      .map((b) => ({
        exitKey: b.exitKey,
        openedAt: b.openedAt,
        openUntil: new Date(b.openUntil).toISOString(),
        retryAfterMs: b.openUntil - nowMs,
        consecutiveFailures: b.consecutiveFailures,
        failedAccountIds: b.failedAccountIds,
        reason: b.reason,
      }))

    const locks = [...activeLocks.values()].map((lock) => ({ ...lock }))
    return {
      activePreset,
      presets: RISK_PRESET_IDS.map((id) => {
        const q = getQuotasForPreset(id)
        return {
          id,
          activeQuota: {
            maxWritesPerHour: q.active.maxWritesPerHour,
            maxWritesPerDay: q.active.maxWritesPerDay,
            minIntervalMs: Number.isFinite(q.active.minIntervalMs) ? q.active.minIntervalMs : null,
          },
        }
      }),
      accounts: accountRisks,
      activeBreakers,
      activeLocks: locks,
      collisionClusters: matrix.collisionClusters,
      consistencySummary: matrix.summary,
      auditLog: state.auditLog.slice(0, 50),
      summary: {
        active: accountRisks.filter((a) => a.stage === 'active').length,
        warming: accountRisks.filter((a) => a.stage === 'warming' || a.stage === 'new').length,
        cooling: accountRisks.filter((a) => a.stage === 'cooling').length,
        restricted: accountRisks.filter((a) => a.stage === 'restricted').length,
        openBreakers: activeBreakers.length,
        activeLocks: locks.length,
      },
    }
  }

  return {
    checkPreflight,
    checkReadPreflight,
    acquireWriteSlot,
    recordWriteSuccess,
    recordWriteFailure,
    recordReadRisk,
    recordReadSuccess,
    recordVerificationRequired,
    getVerificationUrl,
    runRecoveryProbe,
    setStage,
    applyPreset,
    manualOverride,
    clearExitLock,
    recordAuditEvent,
    getOverview,
  }
}
