import { createHash } from 'node:crypto'
import { resolveExplicitOfficialApiKey } from './api-key.js'
import { OmnimuxError } from '../errors/omnimux-error.js'
import { createOfficialClient } from '../official/client.js'

const text = (value) => typeof value === 'string' ? value.trim() : ''
const idValue = (value) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : null
const fail = (code, message, status = 503) => { throw new OmnimuxError(code, message, { status }) }

/**
 * Determine whether a gateway token row is currently enabled, unexpired, and
 * holds usable quota.
 * @param {Record<string, unknown> | null | undefined} row
 * @param {number} [nowSec]
 * @returns {boolean}
 */
export function isTokenUsable(row, nowSec = Date.now() / 1000) {
  if (!row || typeof row !== 'object') return false
  if (!idValue(row.id)) return false
  if (row.status !== 1) return false
  const expired = row.expired_time
  if (expired !== -1 && !(Number.isFinite(expired) && expired > nowSec)) return false
  if (row.unlimited_quota === true) return true
  return Number.isFinite(row.remain_quota) && row.remain_quota > 0
}

function tokenPreferenceScore(row) {
  const noIpLimit = !text(row?.allow_ips) ? 1 : 0
  const noModelLimit = row?.model_limits_enabled !== true ? 1 : 0
  const group = text(row?.group).toLowerCase()
  const generalGroup = (!group || group === 'default' || group === 'auto') ? 1 : 0
  const unlimited = row?.unlimited_quota === true ? 1 : 0
  const quota = Number.isFinite(row?.remain_quota) ? row.remain_quota : 0
  return { noIpLimit, noModelLimit, generalGroup, unlimited, quota, id: idValue(row?.id) ?? Number.MAX_SAFE_INTEGER }
}

/**
 * Pick the best usable gateway token deterministically without mutating any
 * remote state.
 * @param {Array<Record<string, unknown>>} rows
 * @param {number} [nowSec]
 * @returns {Record<string, unknown> | null}
 */
export function pickBestUsableToken(rows, nowSec = Date.now() / 1000) {
  if (!Array.isArray(rows)) return null
  const usable = rows.filter((row) => isTokenUsable(row, nowSec))
  if (usable.length === 0) return null
  usable.sort((left, right) => {
    const a = tokenPreferenceScore(left)
    const b = tokenPreferenceScore(right)
    if (a.noIpLimit !== b.noIpLimit) return b.noIpLimit - a.noIpLimit
    if (a.noModelLimit !== b.noModelLimit) return b.noModelLimit - a.noModelLimit
    if (a.generalGroup !== b.generalGroup) return b.generalGroup - a.generalGroup
    if (a.unlimited !== b.unlimited) return b.unlimited - a.unlimited
    if (a.quota !== b.quota) return b.quota - a.quota
    return a.id - b.id
  })
  return usable[0]
}

/** Default display name for the single auto-provisioned gateway key on 0-key accounts. */
export const DEFAULT_MANAGED_KEY_NAME = 'OmniMux Desktop'

/** Private reference: the site and account own the selected execution key. */
export function accountModelKeyRef(origin, userId) {
  const binding = JSON.stringify([new URL(origin).origin, String(userId)])
  return `OMNIMUX_ACCOUNT_MODEL_KEY_${createHash('sha256').update(binding).digest('hex').toUpperCase()}`
}

/** Secrets and untrusted upstream fields never leave this service. */
function publicName(value, token) {
  return text(value).split(token).join('[已隐藏]')
    .replace(/sk-[A-Za-z0-9_-]{8,}|[A-Za-z0-9_-]{40,}/g, '[已隐藏]').slice(0, 160)
}

function publicItem(row, token) {
  const id = idValue(row?.id)
  if (!id) fail('official-key-invalid-response', '账号密钥列表格式无效', 502)
  return {
    id, name: publicName(row.name, token),
    expired_time: Number.isFinite(row.expired_time) ? row.expired_time : 0,
    remain_quota: Number.isFinite(row.remain_quota) ? row.remain_quota : 0,
    unlimited_quota: row.unlimited_quota === true,
    status: Number.isSafeInteger(row.status) ? row.status : 0,
  }
}

function parseStored(value) {
  if (!text(value)) return null
  let parsed
  try { parsed = JSON.parse(value) } catch { fail('official-credential-invalid', '已保存的分析凭据无效，请在个人资料中重新启用') }
  if (parsed?.version !== 1 || !idValue(parsed.id) || !/^sk-[A-Za-z0-9]{48}$/.test(parsed.key)) {
    fail('official-credential-invalid', '已保存的分析凭据无效，请在个人资料中重新启用')
  }
  return { id: parsed.id, key: parsed.key }
}

/**
 * Selects an existing account key, or auto-creates one default enabled key when
 * an account has zero non-deleted keys (never recreates disabled, expired, or
 * exhausted keys). The account token is used only by the site client, never by
 * a model request.
 */
export function createAccountModelKeyService(deps) {
  const origin = new URL(deps.siteBaseUrl).origin
  const catalogGatewayOrigin = new URL(deps.catalogGatewayBaseUrl || deps.siteBaseUrl).origin
  const credentials = () => deps.getCredentials?.() ?? deps.credentials
  let tail = Promise.resolve()
  const exclusive = (run) => {
    const pending = tail.then(run)
    tail = pending.then(() => undefined, () => undefined)
    return pending
  }

  async function current(verify = false) {
    let token, status
    try {
      token = text(await deps.store.resolve())
      if (verify && typeof deps.identity.load === 'function') {
        const loaded = await deps.identity.load({ verify: true })
        if (loaded.kind === 'self_failed') fail('official-identity-unavailable', '账号身份验证未完成，请检查网络后重试', 502)
        status = loaded.body
      } else {
        status = await deps.identity.status({ verify })
      }
      if (token !== text(await deps.store.resolve())) fail('official-account-changed', '登录账号已变化，请重新读取账号密钥', 409)
    } catch (error) {
      if (error instanceof OmnimuxError) throw error
      fail('official-credential-unavailable', '无法读取登录凭据，请重新登录')
    }
    const userId = idValue(status?.id)
    if (!token || !status?.logged_in) fail('needs-omnimux', '请先登录 OmniMux 账号', 401)
    if (!userId) {
      if (status.verified === false) fail('official-identity-unavailable', '账号身份验证未完成，请检查网络后重试', 502)
      fail('needs-omnimux', '请先登录 OmniMux 账号', 401)
    }
    if (status.base_url && new URL(status.base_url).origin !== origin) fail('official-account-changed', '登录站点已变化，请重新登录', 409)
    return { token, userId, ref: accountModelKeyRef(origin, userId) }
  }

  async function assertCurrent(account) {
    const now = await current()
    if (now.token !== account.token || now.userId !== account.userId || now.ref !== account.ref) {
      fail('official-account-changed', '登录账号已变化，请重新读取账号密钥', 409)
    }
  }

  async function explicit(env = deps.env ?? process.env) {
    return await resolveExplicitOfficialApiKey({
      env,
      credentials: credentials(),
      onCredentialError: () => {
        fail('official-credential-unavailable', '无法读取 OmniMux 调用凭据，请检查凭据服务')
      },
    })
  }

  async function read(account) {
    const service = credentials()
    if (typeof service?.resolve !== 'function') fail('official-credential-unavailable', '凭据服务不可用，请重新打开应用')
    let hit
    try { hit = await service.resolve(account.ref) }
    catch { fail('official-credential-unavailable', '无法读取分析凭据，请检查凭据服务') }
    await assertCurrent(account)
    return parseStored(hit?.value)
  }

  async function request(account, path, method = 'GET', payload = undefined) {
    const client = createOfficialClient({
      siteBaseUrl: origin, fetcher: deps.fetcher,
      resolveApiKey: () => undefined,
      resolveAccess: async () => {
        await assertCurrent(account)
        return { token: account.token, userId: account.userId }
      },
    })
    let response, body
    try {
      response = await client.withPatRaw(path, {
        method,
        ...(payload !== undefined ? { body: payload } : {}),
      })
      body = await response.json()
    } catch (error) {
      if (error instanceof OmnimuxError) throw error
      fail('official-key-request-failed', '读取账号密钥失败，请稍后重试', 502)
    }
    await assertCurrent(account)
    if (!response.ok || body?.success !== true) {
      fail('official-key-request-failed', `账号密钥服务拒绝请求（HTTP ${response.status}），请在控制台检查权限与密钥状态`, response.status >= 400 ? response.status : 502)
    }
    return body.data
  }

  async function fetchRawTokenRows(account, { allowTruncated = false } = {}) {
    const rows = []
    for (let page = 1; page <= 20; page += 1) {
      const data = await request(account, `/api/token/?p=${page}&page_size=100`)
      const pageRows = Array.isArray(data) ? data : data?.items
      if (!Array.isArray(pageRows)) fail('official-key-invalid-response', '账号密钥列表格式无效', 502)
      rows.push(...pageRows)
      if (Array.isArray(data) || pageRows.length < 100 || (Number.isFinite(data.total) && rows.length >= data.total)) break
      if (page === 20 && !allowTruncated) fail('official-key-list-too-large', '账号密钥较多，请先在控制台整理后重新读取', 409)
    }
    return rows
  }

  async function selectWithKey(id) {
    if (!Number.isSafeInteger(id) || id <= 0) fail('omnimux-invalid-request', '请选择账号密钥', 400)
    return exclusive(async () => {
      const account = await current(true)
      const row = publicItem(await request(account, `/api/token/${id}`), account.token)
      if (row.id !== id) fail('official-key-invalid-response', '账号密钥身份不匹配', 502)
      if (row.status !== 1 || (row.expired_time !== -1 && row.expired_time <= Date.now() / 1000)
        || (!row.unlimited_quota && row.remain_quota <= 0)) {
        fail('official-key-unavailable', '此密钥已停用、过期或额度不足，请选择其他密钥', 409)
      }
      const data = await request(account, `/api/token/${id}/key`, 'POST')
      const raw = text(data?.key)
      const key = raw.startsWith('sk-') ? raw : `sk-${raw}`
      if (!/^sk-[A-Za-z0-9]{48}$/.test(key) || key === account.token) fail('official-key-invalid-response', '账号密钥服务未返回有效的调用凭据', 502)
      const service = credentials()
      if (typeof service?.set !== 'function' || typeof service?.resolve !== 'function') fail('official-credential-save-failed', '凭据服务不可写，分析服务尚未启用')
      await assertCurrent(account)
      const value = JSON.stringify({ version: 1, id, key })
      try { await service.set(account.ref, value) }
      catch { fail('official-credential-save-failed', '分析凭据保存失败，请检查凭据服务后重试') }
      const saved = await read(account)
      if (saved?.id !== id || saved.key !== key) fail('official-credential-save-failed', '分析凭据保存未确认，请重新读取账号密钥')
      await assertCurrent(account)
      return { configured: true, source: 'account', selectedId: id, key }
    })
  }

  async function list() {
    const account = await current(true)
    const rawRows = await fetchRawTokenRows(account)
    const items = rawRows.map((row) => publicItem(row, account.token))
    const fromExplicit = await explicit()
    const selected = fromExplicit ? null : await read(account)
    await assertCurrent(account)
    return { items, configured: Boolean(fromExplicit || selected), source: fromExplicit ? 'explicit' : selected ? 'account' : null,
      selectedId: selected?.id ?? null, createUrl: `${origin}/keys/` }
  }

  async function select(id) {
    const { key: _secret, ...publicResult } = await selectWithKey(id)
    return publicResult
  }

  async function resolve(options = {}) {
    const fromExplicit = await explicit(options.env)
    if (fromExplicit) return fromExplicit
    const account = await current(true)
    const selected = await read(account)
    if (!selected) fail('official-credential-required', '请在个人资料中启用 OmniMux 分析服务', 409)
    return selected.key
  }

  /**
   * Resolve a chat-ready gateway API key for the current signed-in account.
   * When an account has zero existing keys and `autoCreate !== false`, creates
   * one default enabled unlimited key via `POST /api/token/` (serialized per
   * service instance and re-checked against fresh server rows). Accounts that
   * already hold disabled, expired, or exhausted keys are never auto-recreated.
   * @param {{ autoSelect?: boolean, autoCreate?: boolean, verify?: boolean, env?: Record<string, string | undefined> }} [options]
   */
  async function resolveChatKey(options = {}) {
    try {
      const fromExplicit = await explicit(options.env)
      if (fromExplicit) return { kind: 'explicit' }
    } catch (error) {
      const code = error instanceof OmnimuxError ? error.code : 'official-credential-unavailable'
      console.warn('[omnimux] resolveChatKey explicit key read failed:', code)
      return { kind: 'unavailable', code }
    }

    let account
    try {
      account = await current(options.verify === true)
    } catch (error) {
      const code = error instanceof OmnimuxError ? error.code : 'official-credential-unavailable'
      if (code === 'needs-omnimux') return { kind: 'signed-out' }
      console.warn('[omnimux] resolveChatKey identity check failed:', code)
      return { kind: 'unavailable', code }
    }

    let selected = null
    try {
      selected = await read(account)
    } catch (error) {
      const code = error instanceof OmnimuxError ? error.code : 'official-credential-unavailable'
      if (code === 'official-credential-invalid') {
        console.warn('[omnimux] invalid stored account model key; attempting reselection')
        selected = null
      } else if (code === 'needs-omnimux') {
        return { kind: 'signed-out' }
      } else {
        console.warn('[omnimux] resolveChatKey stored key read failed:', code)
        return { kind: 'unavailable', code }
      }
    }

    if (selected) {
      return { kind: 'account', userId: account.userId, selectedId: selected.id, key: selected.key }
    }
    if (options.autoSelect === false) {
      return { kind: 'missing', userId: account.userId }
    }

    let rawRows
    try {
      rawRows = await fetchRawTokenRows(account, { allowTruncated: true })
    } catch (error) {
      const code = error instanceof OmnimuxError ? error.code : 'official-key-request-failed'
      if (code === 'needs-omnimux' || (error instanceof OmnimuxError && error.status === 401)) return { kind: 'signed-out' }
      console.warn('[omnimux] resolveChatKey token listing failed:', code)
      return { kind: 'unavailable', code }
    }

    // Only brand-new 0-key accounts trigger auto-provisioning. Do not call
    // `selectWithKey` inside `exclusive` because `exclusive` is non-reentrant.
    if (Array.isArray(rawRows) && rawRows.length === 0 && options.autoCreate !== false) {
      let provisioned
      try {
        provisioned = await exclusive(async () => {
          await assertCurrent(account)
          let alreadySaved = null
          try {
            alreadySaved = await read(account)
          } catch (error) {
            const readCode = error instanceof OmnimuxError ? error.code : 'official-credential-unavailable'
            if (readCode !== 'official-credential-invalid') throw error
          }
          if (alreadySaved) return { kind: 'already-saved', selected: alreadySaved }
          const latestRows = await fetchRawTokenRows(account, { allowTruncated: true })
          if (latestRows.length > 0) return { kind: 'rows', rows: latestRows }
          await request(account, '/api/token/', 'POST', {
            name: DEFAULT_MANAGED_KEY_NAME,
            expired_time: -1,
            remain_quota: 0,
            unlimited_quota: true,
            model_limits_enabled: false,
            model_limits: '',
            group: '',
          })
          await assertCurrent(account)
          const createdRows = await fetchRawTokenRows(account, { allowTruncated: true })
          return { kind: 'rows', rows: createdRows }
        })
      } catch (error) {
        const code = error instanceof OmnimuxError ? error.code : 'official-key-request-failed'
        const status = error instanceof OmnimuxError ? error.status : undefined
        if (status === 401 || (code === 'needs-omnimux' && status !== 403)) {
          return { kind: 'signed-out' }
        }
        if (code !== 'official-account-changed' && (status === 400 || status === 403 || status === 409)) {
          console.warn('[omnimux] resolveChatKey default key creation rejected:', code, status)
          return { kind: 'no-usable-key', userId: account.userId }
        }
        console.warn('[omnimux] resolveChatKey default key creation failed:', code)
        return { kind: 'unavailable', code }
      }
      if (provisioned.kind === 'already-saved') {
        return { kind: 'account', userId: account.userId, selectedId: provisioned.selected.id, key: provisioned.selected.key }
      }
      rawRows = provisioned.rows
    }

    const candidates = []
    const remaining = Array.isArray(rawRows) ? [...rawRows] : []
    const nowSec = Date.now() / 1000
    while (remaining.length > 0) {
      const best = pickBestUsableToken(remaining, nowSec)
      if (!best) break
      candidates.push(best)
      const index = remaining.indexOf(best)
      if (index >= 0) remaining.splice(index, 1)
      else break
    }
    if (candidates.length === 0) {
      return { kind: 'no-usable-key', userId: account.userId }
    }

    let lastUnavailableCode = ''
    for (const candidate of candidates) {
      try {
        const saved = await selectWithKey(Number(candidate.id))
        await assertCurrent(account)
        return { kind: 'account', userId: account.userId, selectedId: saved.selectedId, key: saved.key }
      } catch (error) {
        const code = error instanceof OmnimuxError ? error.code : 'official-key-request-failed'
        if (code === 'needs-omnimux' || (error instanceof OmnimuxError && error.status === 401)) return { kind: 'signed-out' }
        if (code === 'official-key-unavailable') {
          lastUnavailableCode = code
          console.warn('[omnimux] candidate token became unavailable during selection; trying next')
          continue
        }
        console.warn('[omnimux] resolveChatKey token selection failed:', code)
        return { kind: 'unavailable', code }
      }
    }
    return lastUnavailableCode ? { kind: 'no-usable-key', userId: account.userId } : { kind: 'unavailable', code: 'official-key-request-failed' }
  }

  /** @param {string | number} userId */
  async function isStillCurrentAccount(userId) {
    if (userId == null || String(userId).trim() === '') return false
    try {
      const now = await current(false)
      return String(now.userId) === String(userId)
    } catch (error) {
      console.warn('[omnimux] account verification failed:', error instanceof OmnimuxError ? error.code : 'unknown')
      return false
    }
  }

  /** Use the verified selection for the account that owns the displayed prices. */
  async function resolveCatalogKey({ apiKey, baseUrl, accountId }) {
    const account = await current()
    if (String(account.userId) !== accountId || new URL(baseUrl).origin !== catalogGatewayOrigin) {
      fail('official-account-changed', '目录账号或站点已变化，请重新选择线路', 409)
    }
    const selected = await read(account)
    if (!selected || (apiKey && selected.key !== apiKey)) {
      fail('official-account-key-mismatch', '请使用当前已登录账号中已验证的调用密钥，以使用此线路和价格', 409)
    }
    return selected.key
  }

  return { list, select, resolve, resolveCatalogKey, resolveChatKey, isStillCurrentAccount }
}
