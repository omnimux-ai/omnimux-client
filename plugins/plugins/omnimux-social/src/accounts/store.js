import { normalizePlatformId } from 'dsh-ui-kit/social-platforms'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { atomicWriteJson } from '../../lib/host-kit.js'
import { ACCOUNT_STATUSES, DEVICE_OS_LIST, DEVICE_PROVIDERS, LOGIN_STATES, RUNTIME_KINDS, SUPPORTED_PLATFORMS } from '../constants.js'
import { SocialError } from '../errors.js'
import { sanitizeSafeHttpUrl } from '../redact.js'

const PLATFORM_SET = new Set(SUPPORTED_PLATFORMS)
const STATUS_SET = new Set(ACCOUNT_STATUSES)
const LOGIN_SET = new Set(LOGIN_STATES)
const RUNTIME_KIND_SET = new Set(RUNTIME_KINDS)
const DEVICE_PROVIDER_SET = new Set(DEVICE_PROVIDERS)
const DEVICE_OS_SET = new Set(DEVICE_OS_LIST)

function cleanRuntimeKind(raw, fallbackDeviceId = null) {
  if (raw === undefined || raw === null || raw === '') {
    return fallbackDeviceId ? 'device' : 'browser'
  }
  const val = String(raw).trim().toLowerCase()
  if (!RUNTIME_KIND_SET.has(val)) {
    throw new SocialError('invalid-input', `Unsupported runtimeKind "${raw}". Allowed: ${RUNTIME_KINDS.join(', ')}`)
  }
  return val
}

function cleanDeviceProvider(raw) {
  if (raw === undefined || raw === null || raw === '') return 'local'
  const val = String(raw).trim().toLowerCase()
  if (!DEVICE_PROVIDER_SET.has(val)) {
    throw new SocialError('invalid-input', `Unsupported deviceProvider "${raw}"`)
  }
  if (val === 'cloud') {
    throw new SocialError('provider-unavailable', '云设备暂未开放，请选择本地设备')
  }
  return val
}

function cleanDeviceOs(raw) {
  if (raw === undefined || raw === null || raw === '') return 'ios'
  const val = String(raw).trim().toLowerCase()
  if (!DEVICE_OS_SET.has(val)) {
    throw new SocialError('invalid-input', `Unsupported deviceOs "${raw}". Only iOS is supported`)
  }
  return val
}

function cleanPlatform(raw) {
  const mapped = normalizePlatformId(raw)
  if (!mapped || !PLATFORM_SET.has(mapped)) {
    throw new SocialError('invalid-input', `Unsupported platform "${raw}". Allowed: ${SUPPORTED_PLATFORMS.join(', ')}`)
  }
  return mapped
}

function normalizeHandle(raw) {
  const val = String(raw || '').trim()
  if (!val) throw new SocialError('invalid-input', 'Account handle is required')
  return val.startsWith('@') ? val : `@${val}`
}

function cleanOptionalCount(value) {
  if (value === null || value === undefined || value === '') return null
  const num = Number(value)
  if (!Number.isFinite(num) || num < 0) return null
  return Math.trunc(num)
}

function cleanOptionalIso(value) {
  if (value === null || value === undefined || value === '') return null
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function cleanOptionalIp(value) {
  if (value === null || value === undefined || value === '') return null
  const s = typeof value === 'string' ? value.trim() : ''
  if (!s) return null
  if (isIP(s) === 0) {
    throw new SocialError('invalid-input', `Invalid IP address "${s}"`)
  }
  return s
}

function cleanOptionalAvatarUrl(value) {
  return sanitizeSafeHttpUrl(value)
}

const accountsWriteTails = new Map()

/**
 * Atomic JSON account matrix store under `$DSH_HOME/omnimux/social/accounts.json`.
 * Enforces strict UI-Only owner lock on `agent_usable` / `agentUsable` and serializes mutations.
 */
export function createAccountsStore({ accountsFile, now = () => new Date().toISOString(), logger }) {
  async function withWriteLock(fn) {
    const prev = accountsWriteTails.get(accountsFile) ?? Promise.resolve()
    const run = prev.then(fn, fn)
    const tail = run.then(() => undefined, () => undefined)
    accountsWriteTails.set(accountsFile, tail)
    try {
      return await run
    } finally {
      if (accountsWriteTails.get(accountsFile) === tail) {
        accountsWriteTails.delete(accountsFile)
      }
    }
  }
  async function readAll() {
    let parsed
    try {
      parsed = JSON.parse(await readFile(accountsFile, 'utf8'))
    } catch (err) {
      if (err?.code === 'ENOENT') return []
      logger?.warn?.('omnimux-social: accounts.json read failed', { error: err?.message })
      throw new SocialError('runtime-unavailable', 'Failed reading accounts ledger')
    }
    const items = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.accounts) ? parsed.accounts : null
    if (!items) throw new SocialError('runtime-unavailable', 'Invalid accounts ledger format')
    return items.map((acc) => (
      acc && typeof acc === 'object'
        ? {
            ...acc,
            runtimeKind: acc.runtimeKind === 'device' ? 'device' : acc.runtimeKind === 'official_api' ? 'official_api' : 'browser',
            deviceId: typeof acc.deviceId === 'string' && acc.deviceId.trim() ? acc.deviceId.trim() : null,
            deviceProvider: acc.runtimeKind === 'device' ? (acc.deviceProvider || 'local') : (acc.deviceProvider ?? null),
            deviceOs: acc.runtimeKind === 'device' ? (acc.deviceOs || 'ios') : (acc.deviceOs ?? null),
            avatarUrl: cleanOptionalAvatarUrl(acc.avatarUrl),
            strictExitIpLock: acc.runtimeKind === 'browser' || !acc.runtimeKind ? Boolean(acc.strictExitIpLock) : false,
            boundExitIp: acc.runtimeKind === 'browser' || !acc.runtimeKind ? cleanOptionalIp(acc.boundExitIp) : null,
            boundExitIpAt: acc.runtimeKind === 'browser' || !acc.runtimeKind ? cleanOptionalIso(acc.boundExitIpAt) : null,
          }
        : acc
    ))
  }

  async function writeAll(accounts) {
    await atomicWriteJson(accountsFile, { version: 1, accounts }, { mode: 0o600, dirMode: 0o700, fsync: false })
  }

  async function list(filter = {}) {
    const all = await readAll()
    return all.filter((acc) => {
      if (filter.platform && filter.platform !== 'all' && acc.platform !== cleanPlatform(filter.platform)) return false
      if (filter.group && filter.group !== 'all' && acc.group !== filter.group) return false
      if (filter.status && filter.status !== 'all' && acc.status !== filter.status) return false
      if (filter.runtimeKind && filter.runtimeKind !== 'all' && (acc.runtimeKind || 'browser') !== filter.runtimeKind) return false
      if (filter.deviceId && acc.deviceId !== filter.deviceId) return false
      if (typeof filter.agentUsable === 'boolean' && Boolean(acc.agent_usable) !== filter.agentUsable) return false
      if (filter.loginState && filter.loginState !== 'all' && acc.loginState !== filter.loginState) return false
      if (filter.search) {
        const q = String(filter.search).trim().toLowerCase()
        const hay = `${acc.handle} ${acc.displayName || ''} ${acc.group || ''} ${acc.platform}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }

  async function getById(id) {
    if (!id) throw new SocialError('invalid-input', 'Account id is required')
    const all = await readAll()
    const item = all.find((acc) => acc.id === id)
    if (!item) throw new SocialError('not-found', `Account "${id}" not found`)
    return item
  }

  async function create(input = {}, { caller = 'ui' } = {}) {
    if (caller === 'agent' && (Object.hasOwn(input, 'agent_usable') || Object.hasOwn(input, 'agentUsable'))) {
      throw new SocialError(
        'account-permission-owner-only',
        'AI authorization toggle (agent_usable) is locked to direct UI owner actions only',
      )
    }
    return withWriteLock(async () => {
      const all = await readAll()
      const platform = cleanPlatform(input.platform || 'tiktok')
      const handle = normalizeHandle(input.handle)
      const duplicate = all.find(
        (item) => item.platform === platform && item.handle.toLowerCase() === handle.toLowerCase() && item.status !== 'archived',
      )
      if (duplicate) {
        throw new SocialError('conflict', `Account "${handle}" on "${platform}" already exists`)
      }
      const ts = now()
      const loginState = LOGIN_SET.has(input.loginState) ? input.loginState : 'needs_login'
      const status = STATUS_SET.has(input.status) ? input.status : 'active'
      const deviceId = typeof input.deviceId === 'string' && input.deviceId.trim() ? input.deviceId.trim() : null
      const runtimeKind = cleanRuntimeKind(input.runtimeKind, deviceId)
      const deviceProvider = runtimeKind === 'device' ? cleanDeviceProvider(input.deviceProvider) : null
      const deviceOs = runtimeKind === 'device' ? cleanDeviceOs(input.deviceOs) : null
      const record = {
        id: input.id || `acc_${randomUUID().slice(0, 8)}`,
        platform,
        handle,
        displayName: typeof input.displayName === 'string' && input.displayName.trim() ? input.displayName.trim() : handle,
        group: typeof input.group === 'string' && input.group.trim() ? input.group.trim() : 'default',
        runtimeKind,
        profileId: runtimeKind === 'browser' && typeof input.profileId === 'string' && input.profileId.trim() ? input.profileId.trim() : null,
        proxyId: runtimeKind === 'browser' && typeof input.proxyId === 'string' && input.proxyId.trim() ? input.proxyId.trim() : null,
        deviceId: runtimeKind === 'device' ? deviceId : null,
        deviceProvider,
        deviceOs,
        platformUid: typeof input.platformUid === 'string' && input.platformUid.trim() ? input.platformUid.trim() : null,
        avatarUrl: cleanOptionalAvatarUrl(input.avatarUrl),
        status,
        loginState,
        agent_usable: caller === 'ui'
          ? (typeof input.agent_usable === 'boolean'
            ? input.agent_usable
            : typeof input.agentUsable === 'boolean'
              ? input.agentUsable
              : true)
          : true,
        strictExitIpLock: runtimeKind === 'browser' ? Boolean(input.strictExitIpLock) : false,
        boundExitIp: runtimeKind === 'browser' ? cleanOptionalIp(input.boundExitIp) : null,
        boundExitIpAt: runtimeKind === 'browser' ? cleanOptionalIso(input.boundExitIpAt) : null,
        notes: typeof input.notes === 'string' ? input.notes : '',
        lastProbedAt: input.lastProbedAt || null,
        lastUsedAt: input.lastUsedAt || null,
        followerCount: cleanOptionalCount(input.followerCount),
        worksCount: cleanOptionalCount(input.worksCount),
        lastAnalyticsSyncAt: cleanOptionalIso(input.lastAnalyticsSyncAt),
        createdAt: ts,
        updatedAt: ts,
      }
      all.push(record)
      await writeAll(all)
      return record
    })
  }

  async function update(id, patch = {}, { caller = 'ui' } = {}) {
    if (caller === 'agent' && (Object.hasOwn(patch, 'agent_usable') || Object.hasOwn(patch, 'agentUsable'))) {
      throw new SocialError(
        'account-permission-owner-only',
        'Only direct owner actions in the UI may enable or disable agent_usable for an account',
      )
    }
    return withWriteLock(async () => {
      const all = await readAll()
      const idx = all.findIndex((item) => item.id === id)
      if (idx === -1) throw new SocialError('not-found', `Account "${id}" not found`)
      const cur = all[idx]
      const next = { ...cur }

      if (patch.platform !== undefined) next.platform = cleanPlatform(patch.platform)
      if (patch.handle !== undefined) next.handle = normalizeHandle(patch.handle)
      if (patch.displayName !== undefined) next.displayName = String(patch.displayName || '').trim() || next.handle
      if (patch.group !== undefined) next.group = String(patch.group || '').trim() || 'default'
      if (patch.runtimeKind !== undefined) next.runtimeKind = cleanRuntimeKind(patch.runtimeKind, patch.deviceId ?? next.deviceId)
      if (patch.deviceId !== undefined) next.deviceId = patch.deviceId ? String(patch.deviceId).trim() : null
      if (patch.deviceProvider !== undefined) {
        next.deviceProvider = patch.deviceProvider ? cleanDeviceProvider(patch.deviceProvider) : null
      }
      if (patch.deviceOs !== undefined) {
        next.deviceOs = patch.deviceOs ? cleanDeviceOs(patch.deviceOs) : null
      }
      if (caller === 'agent' && cur.strictExitIpLock === true) {
        if ((next.runtimeKind || 'browser') === 'device') {
          throw new SocialError(
            'account-permission-owner-only',
            'Switching a locked browser account to device runtime is restricted to direct owner UI actions only',
          )
        }
        if (patch.strictExitIpLock !== undefined && patch.strictExitIpLock !== true) {
          throw new SocialError(
            'account-permission-owner-only',
            'Unlocking strictExitIpLock is restricted to direct owner UI actions only',
          )
        }
        if (patch.boundExitIp !== undefined && cleanOptionalIp(patch.boundExitIp) !== cleanOptionalIp(cur.boundExitIp)) {
          throw new SocialError(
            'account-permission-owner-only',
            'Rebinding an existing locked boundExitIp is restricted to direct owner UI actions only',
          )
        }
        if (patch.boundExitIpAt !== undefined && cleanOptionalIso(patch.boundExitIpAt) !== cleanOptionalIso(cur.boundExitIpAt)) {
          throw new SocialError(
            'account-permission-owner-only',
            'Modifying boundExitIpAt on a locked account is restricted to direct owner UI actions only',
          )
        }
      }
      if ((next.runtimeKind || 'browser') === 'device') {
        next.deviceProvider = next.deviceProvider || 'local'
        next.deviceOs = next.deviceOs || 'ios'
        next.profileId = null
        next.proxyId = null
        next.strictExitIpLock = false
        next.boundExitIp = null
        next.boundExitIpAt = null
      }
      if ((next.runtimeKind || 'browser') === 'official_api') {
        next.deviceId = null
        next.deviceProvider = null
        next.deviceOs = null
        next.profileId = null
        next.proxyId = null
        next.strictExitIpLock = false
        next.boundExitIp = null
        next.boundExitIpAt = null
      }
      if ((next.runtimeKind || 'browser') === 'browser') {
        if (patch.strictExitIpLock !== undefined) next.strictExitIpLock = Boolean(patch.strictExitIpLock)
        if (patch.boundExitIp !== undefined) next.boundExitIp = cleanOptionalIp(patch.boundExitIp)
        if (patch.boundExitIpAt !== undefined) next.boundExitIpAt = cleanOptionalIso(patch.boundExitIpAt)
      }
      if (patch.profileId !== undefined && (next.runtimeKind || 'browser') === 'browser') {
        next.profileId = patch.profileId ? String(patch.profileId).trim() : null
      }
      if (patch.proxyId !== undefined && (next.runtimeKind || 'browser') === 'browser') {
        next.proxyId = patch.proxyId ? String(patch.proxyId).trim() : null
      }
      if (patch.platformUid !== undefined) next.platformUid = patch.platformUid ? String(patch.platformUid).trim() : null
      if (patch.avatarUrl !== undefined) next.avatarUrl = cleanOptionalAvatarUrl(patch.avatarUrl)
      if (patch.notes !== undefined) next.notes = String(patch.notes || '')
      if (patch.lastProbedAt !== undefined) next.lastProbedAt = patch.lastProbedAt
      if (patch.lastUsedAt !== undefined) next.lastUsedAt = patch.lastUsedAt
      if (patch.followerCount !== undefined) next.followerCount = cleanOptionalCount(patch.followerCount)
      if (patch.worksCount !== undefined) next.worksCount = cleanOptionalCount(patch.worksCount)
      if (patch.lastAnalyticsSyncAt !== undefined) next.lastAnalyticsSyncAt = cleanOptionalIso(patch.lastAnalyticsSyncAt)
      if (patch.loginState !== undefined) {
        if (!LOGIN_SET.has(patch.loginState)) {
          throw new SocialError('invalid-input', `Invalid loginState "${patch.loginState}"`)
        }
        next.loginState = patch.loginState
      }
      if (patch.status !== undefined) {
        if (!STATUS_SET.has(patch.status)) {
          throw new SocialError('invalid-input', `Invalid status "${patch.status}"`)
        }
        next.status = patch.status
      }
      if (caller === 'ui' && (typeof patch.agent_usable === 'boolean' || typeof patch.agentUsable === 'boolean')) {
        next.agent_usable = Boolean(patch.agent_usable ?? patch.agentUsable)
      }
      next.updatedAt = now()
      all[idx] = next
      await writeAll(all)
      return next
    })
  }

  async function remove(id) {
    return withWriteLock(async () => {
      const all = await readAll()
      const idx = all.findIndex((item) => item.id === id)
      if (idx === -1) throw new SocialError('not-found', `Account "${id}" not found`)
      const [removed] = all.splice(idx, 1)
      await writeAll(all)
      return removed
    })
  }

  return {
    list,
    getById,
    create,
    update,
    remove,
  }
}
