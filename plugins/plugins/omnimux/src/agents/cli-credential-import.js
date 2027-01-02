import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { KIMI_CREDENTIAL_FILE } from './cli-registry.js'

const MAX_CREDENTIAL_FILE_BYTES = 256 * 1024
const OPENAI_AUTH_CLAIM = 'https://api.openai.com/auth'
export const KIMI_MANAGED_PROVIDER = 'managed:kimi-code'
export const KIMI_OAUTH_KEY = 'oauth/kimi-code'
export { KIMI_CREDENTIAL_FILE } from './cli-registry.js'

export function resolveKimiCodeHome(home, env) {
  return nonEmptyString(env?.KIMI_CODE_HOME) || path.join(home, '.kimi-code')
}

/**
 * Single source of truth mapping OmniMux agent ids to DSH `llm-pi-ai` catalog
 * routes, `ctx.credentials` record keys, OAuth modes, and read-only local CLI
 * credential import descriptors.
 */
export const SUBSCRIPTION_PROVIDERS = Object.freeze({
  codex: Object.freeze({
    agentId: 'codex',
    providerId: 'openai-codex',
    recordKey: 'llm-pi-ai/openai-codex',
    displayName: 'Codex',
    oauthMethods: Object.freeze(['browser', 'device_code']),
    // Pin SSE transport to avoid pi-ai's 15s WebSocket handshake timeout under proxies.
    profile: Object.freeze({ displayName: 'Codex', transport: 'sse' }),
    preferredDefaultModels: Object.freeze(['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-5.6-sol', 'gpt-5.5']),
    cliImportKind: 'codex-auth-json',
  }),
  claude: Object.freeze({
    agentId: 'claude',
    providerId: 'anthropic',
    recordKey: 'llm-pi-ai/anthropic',
    displayName: 'Claude',
    oauthMethods: Object.freeze(['browser', 'copy_code']),
    profile: Object.freeze({ displayName: 'Claude' }),
    preferredDefaultModels: Object.freeze(['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5', 'claude-sonnet-4-6', 'claude-opus-4-6', 'claude-sonnet-4-5']),
    cliImportKind: 'claude-credentials-json',
  }),
  kimi: Object.freeze({
    agentId: 'kimi',
    providerId: 'kimi-coding',
    recordKey: 'llm-pi-ai/kimi-coding',
    displayName: 'Kimi Code',
    oauthMethods: Object.freeze(['device_code']),
    profile: Object.freeze({ displayName: 'Kimi Code' }),
    preferredDefaultModels: Object.freeze(['k3', 'k3-256k', 'kimi-for-coding']),
    cliImportKind: 'kimi-credentials-dir',
  }),
})

/** @param {string} agentId */
export function subscriptionSpecFor(agentId) {
  const key = typeof agentId === 'string' ? agentId.trim().toLowerCase() : ''
  return Object.prototype.hasOwnProperty.call(SUBSCRIPTION_PROVIDERS, key)
    ? SUBSCRIPTION_PROVIDERS[key]
    : null
}

/** @param {string} providerId */
export function agentIdForSubscriptionProvider(providerId) {
  const key = typeof providerId === 'string' ? providerId.trim().toLowerCase() : ''
  for (const spec of Object.values(SUBSCRIPTION_PROVIDERS)) {
    if (spec.providerId === key) return spec.agentId
  }
  return ''
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

/**
 * Decode a JWT payload segment without verifying signatures (used only to extract
 * non-secret `exp` and `chatgpt_account_id` metadata from a user's own local token).
 * @param {string} token
 * @returns {Record<string, unknown> | null}
 */
export function decodeJwtPayload(token) {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8')
    const parsed = JSON.parse(json)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch (err) {
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import jwt decode failed:', err?.name || 'error')
    return null
  }
}

/**
 * Normalize an expiration value (epoch seconds, epoch ms, or ISO timestamp) to
 * epoch ms; returns 0 when absent or unparseable so pi-ai triggers a locked refresh.
 * @param {unknown} value
 * @returns {number}
 */
function normalizeExpiresMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.floor(value * 1000) : Math.floor(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const numeric = Number(value.trim())
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric < 1e12 ? Math.floor(numeric * 1000) : Math.floor(numeric)
    }
    const parsed = Date.parse(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return 0
}

function canonicalPath(target, fsImpl) {
  try {
    return typeof fsImpl.realpathSync === 'function' ? fsImpl.realpathSync(target) : path.resolve(target)
  } catch (err) {
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import realpath failed:', err?.code || 'error')
    return ''
  }
}

function isWithinRoot(candidate, root) {
  if (!candidate || !root) return false
  const rel = path.relative(root, candidate)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

/**
 * Read a JSON object from an allowlisted path, enforcing regular-file checks,
 * symlink root containment, and size bounds.
 * @param {string} filePath
 * @param {string[]} allowedRoots
 * @param {typeof fs} fsImpl
 * @returns {{ status: 'ok', data: Record<string, unknown> } | { status: 'missing' | 'rejected' | 'malformed' }}
 */
function readSafeJsonFile(filePath, allowedRoots, fsImpl) {
  let exists = false
  try {
    exists = fsImpl.existsSync(filePath)
  } catch (err) {
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import existsSync failed:', err?.code || 'error')
    exists = false
  }
  if (!exists) return { status: 'missing' }

  const resolvedFile = canonicalPath(filePath, fsImpl)
  const resolvedRoots = allowedRoots
    .map((root) => canonicalPath(root, fsImpl) || path.resolve(root))
    .filter(Boolean)
  if (!resolvedFile || !resolvedRoots.some((root) => isWithinRoot(resolvedFile, root))) {
    return { status: 'rejected' }
  }

  let stat = null
  try {
    stat = typeof fsImpl.statSync === 'function' ? fsImpl.statSync(resolvedFile) : null
  } catch (err) {
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import statSync failed:', err?.code || 'error')
    return { status: 'missing' }
  }
  if (stat) {
    if (typeof stat.isFile === 'function' && !stat.isFile()) return { status: 'rejected' }
    if (typeof stat.size === 'number' && stat.size > MAX_CREDENTIAL_FILE_BYTES) return { status: 'rejected' }
  }

  try {
    const raw = fsImpl.readFileSync(resolvedFile, 'utf8')
    const parsed = JSON.parse(String(raw || ''))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'malformed' }
    }
    return {
      status: 'ok',
      data: /** @type {Record<string, unknown>} */ (parsed),
    }
  } catch (err) {
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import json read failed:', err?.code || err?.name || 'error')
    return { status: 'malformed' }
  }
}

function isMissingFileError(err) {
  return err?.code === 'ENOENT' || err?.code === 'ENOTDIR'
}

async function canonicalPathAsync(target, fsPromisesImpl) {
  try {
    return typeof fsPromisesImpl.realpath === 'function'
      ? await fsPromisesImpl.realpath(target)
      : path.resolve(target)
  } catch (err) {
    if (isMissingFileError(err)) return ''
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import async realpath failed:', err?.code || 'error')
    return ''
  }
}

/**
 * Async equivalent of {@link readSafeJsonFile} for Host runtime paths where
 * synchronous filesystem I/O is prohibited.
 * @param {string} filePath
 * @param {string[]} allowedRoots
 * @param {typeof fs.promises} fsPromisesImpl
 * @returns {Promise<{ status: 'ok', data: Record<string, unknown> } | { status: 'missing' | 'rejected' | 'malformed' }>}
 */
async function readSafeJsonFileAsync(filePath, allowedRoots, fsPromisesImpl) {
  let resolvedFile = ''
  try {
    resolvedFile = typeof fsPromisesImpl.realpath === 'function'
      ? await fsPromisesImpl.realpath(filePath)
      : path.resolve(filePath)
  } catch (err) {
    if (isMissingFileError(err)) return { status: 'missing' }
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import async realpath failed:', err?.code || 'error')
    return { status: 'rejected' }
  }

  const resolvedRoots = (await Promise.all(
    allowedRoots.map(async (root) => (await canonicalPathAsync(root, fsPromisesImpl)) || path.resolve(root)),
  )).filter(Boolean)
  if (!resolvedFile || !resolvedRoots.some((root) => isWithinRoot(resolvedFile, root))) {
    return { status: 'rejected' }
  }

  if (typeof fsPromisesImpl.open === 'function') {
    const flags = (fs.constants?.O_RDONLY ?? 0)
      | (fs.constants?.O_NOFOLLOW ?? 0)
      | (fs.constants?.O_NONBLOCK ?? 0)
    let fh = null
    try {
      fh = await fsPromisesImpl.open(resolvedFile, flags)
    } catch (err) {
      if (isMissingFileError(err)) return { status: 'missing' }
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import async open failed:', err?.code || 'error')
      return { status: 'rejected' }
    }
    try {
      const stat = await fh.stat()
      if (typeof stat?.isFile === 'function' && !stat.isFile()) return { status: 'rejected' }
      if (typeof stat?.size === 'number' && stat.size > MAX_CREDENTIAL_FILE_BYTES) return { status: 'rejected' }

      const maxRead = MAX_CREDENTIAL_FILE_BYTES + 1
      const buf = Buffer.allocUnsafe(maxRead)
      let total = 0
      while (total < maxRead) {
        const { bytesRead } = await fh.read(buf, total, maxRead - total, null)
        if (!bytesRead) break
        total += bytesRead
      }
      if (total > MAX_CREDENTIAL_FILE_BYTES) return { status: 'rejected' }
      const parsed = JSON.parse(buf.subarray(0, total).toString('utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { status: 'malformed' }
      }
      return {
        status: 'ok',
        data: /** @type {Record<string, unknown>} */ (parsed),
      }
    } catch (err) {
      if (isMissingFileError(err)) return { status: 'missing' }
      if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import async fd read failed:', err?.code || err?.name || 'error')
      return { status: 'malformed' }
    } finally {
      await fh.close().catch(() => {})
    }
  }

  let stat = null
  try {
    stat = typeof fsPromisesImpl.stat === 'function' ? await fsPromisesImpl.stat(resolvedFile) : null
  } catch (err) {
    if (isMissingFileError(err)) return { status: 'missing' }
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import async stat failed:', err?.code || 'error')
    return { status: 'rejected' }
  }
  if (stat) {
    if (typeof stat.isFile === 'function' && !stat.isFile()) return { status: 'rejected' }
    if (typeof stat.size === 'number' && stat.size > MAX_CREDENTIAL_FILE_BYTES) return { status: 'rejected' }
  }

  try {
    const raw = await fsPromisesImpl.readFile(resolvedFile, 'utf8')
    const parsed = JSON.parse(String(raw || ''))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { status: 'malformed' }
    }
    return {
      status: 'ok',
      data: /** @type {Record<string, unknown>} */ (parsed),
    }
  } catch (err) {
    if (isMissingFileError(err)) return { status: 'missing' }
    if (process.env.OMNIMUX_DEBUG) console.debug('[omnimux] cli-import async json read failed:', err?.code || err?.name || 'error')
    return { status: 'malformed' }
  }
}

/**
 * Resolve the single allowlisted credential file and root boundaries for a
 * subscription CLI agent so sync and async readers stay identical.
 * @param {string} agentId
 * @param {{ home: string, env: Record<string, string|undefined> }} options
 */
function resolveCliCredentialTarget(agentId, { home, env }) {
  const spec = subscriptionSpecFor(agentId)
  if (!spec) return { ok: false, reason: 'unsupported' }

  if (spec.cliImportKind === 'codex-auth-json') {
    const codexHomeRaw = nonEmptyString(env?.CODEX_HOME)
    const codexDir = codexHomeRaw && path.isAbsolute(codexHomeRaw)
      ? codexHomeRaw
      : path.join(home, '.codex')
    const allowedRoots = [home]
    if (codexHomeRaw && path.isAbsolute(codexHomeRaw)) allowedRoots.push(codexHomeRaw)
    return {
      ok: true,
      kind: spec.cliImportKind,
      filePath: path.join(codexDir, 'auth.json'),
      allowedRoots,
    }
  }

  if (spec.cliImportKind === 'kimi-credentials-dir') {
    const dataHome = resolveKimiCodeHome(home, env)
    if (!path.isAbsolute(dataHome)) return { ok: false, reason: 'malformed' }
    return {
      ok: true,
      kind: spec.cliImportKind,
      filePath: path.join(dataHome, KIMI_CREDENTIAL_FILE),
      allowedRoots: [dataHome],
    }
  }

  if (spec.cliImportKind === 'claude-credentials-json') {
    const configHome = nonEmptyString(env?.CLAUDE_CONFIG_DIR) || path.join(home, '.claude')
    if (!path.isAbsolute(configHome)) return { ok: false, reason: 'malformed' }
    return {
      ok: true,
      kind: spec.cliImportKind,
      filePath: path.join(configHome, '.credentials.json'),
      allowedRoots: [configHome],
    }
  }

  return { ok: false, reason: 'unsupported' }
}

/**
 * Parse OpenAI Codex CLI `auth.json` payload into a DSH `GrantRecord` matching
 * pi-ai's `openai-codex` OAuth credential shape (`{ type: 'oauth', access, refresh, expires, accountId }`).
 */
function parseCodexGrantData(data, cliSignedIn) {
  const tokens = data.tokens && typeof data.tokens === 'object' && !Array.isArray(data.tokens)
    ? /** @type {Record<string, unknown>} */ (data.tokens)
    : data
  const access = nonEmptyString(tokens.access_token)
  const refresh = nonEmptyString(tokens.refresh_token)
  if (!access) {
    const apiKey = nonEmptyString(data.OPENAI_API_KEY) || nonEmptyString(data.api_key)
    const authMode = nonEmptyString(data.auth_mode).toLowerCase()
    if (apiKey || authMode === 'apikey' || authMode === 'api_key') {
      return { ok: false, reason: 'api-key-mode' }
    }
    return { ok: false, reason: cliSignedIn ? 'keyring-or-external' : 'malformed' }
  }
  if (!refresh) {
    return { ok: false, reason: 'malformed' }
  }

  const jwt = decodeJwtPayload(access)
  const authClaim = jwt && typeof jwt[OPENAI_AUTH_CLAIM] === 'object' && jwt[OPENAI_AUTH_CLAIM] !== null
    ? /** @type {Record<string, unknown>} */ (jwt[OPENAI_AUTH_CLAIM])
    : null
  const accountId = nonEmptyString(tokens.account_id)
    || nonEmptyString(data.account_id)
    || nonEmptyString(authClaim?.chatgpt_account_id)
  if (!accountId) {
    return { ok: false, reason: 'malformed' }
  }

  const expires = normalizeExpiresMs(jwt?.exp) || normalizeExpiresMs(tokens.expires_at ?? tokens.expires)
  return {
    ok: true,
    source: 'file',
    expiresAt: expires,
    grant: {
      kind: 'grant',
      payload: {
        type: 'oauth',
        access,
        refresh,
        expires,
        accountId,
      },
    },
  }
}

/**
 * Parse managed Kimi Code OAuth credential JSON.
 */
function parseKimiGrantData(data) {
  const access = nonEmptyString(data.access_token)
  const refresh = nonEmptyString(data.refresh_token)
  if (!access || !refresh) return { ok: false, reason: 'malformed' }
  const expires = normalizeExpiresMs(data.expires_at ?? data.expires)
  return {
    ok: true,
    source: 'file',
    expiresAt: expires,
    grant: { kind: 'grant', payload: { type: 'oauth', access, refresh, expires } },
  }
}

/**
 * Parse Claude Code file-based `~/.claude/.credentials.json` (Linux / file store).
 * Never queries macOS Keychain; when absent on a signed-in machine, callers
 * report `keyring-or-external` so UI routes cleanly to in-app OAuth (Route 1).
 */
function parseClaudeGrantData(data, cliSignedIn) {
  const nested = data.claudeAiOauth && typeof data.claudeAiOauth === 'object' && !Array.isArray(data.claudeAiOauth)
    ? /** @type {Record<string, unknown>} */ (data.claudeAiOauth)
    : data
  const access = nonEmptyString(nested.accessToken ?? nested.access_token)
  const refresh = nonEmptyString(nested.refreshToken ?? nested.refresh_token)
  if (!access || !refresh) {
    return { ok: false, reason: cliSignedIn ? 'keyring-or-external' : 'malformed' }
  }
  const expires = normalizeExpiresMs(nested.expiresAt ?? nested.expires_at ?? nested.expires)
  return {
    ok: true,
    source: 'file',
    expiresAt: expires,
    grant: {
      kind: 'grant',
      payload: {
        type: 'oauth',
        access,
        refresh,
        expires,
      },
    },
  }
}

function parseReadResult(kind, read, cliSignedIn) {
  if (read.status === 'missing') {
    return { ok: false, reason: cliSignedIn ? 'keyring-or-external' : 'missing' }
  }
  if (read.status !== 'ok') {
    return { ok: false, reason: 'malformed' }
  }
  if (kind === 'codex-auth-json') return parseCodexGrantData(read.data, cliSignedIn)
  if (kind === 'kimi-credentials-dir') return parseKimiGrantData(read.data)
  if (kind === 'claude-credentials-json') return parseClaudeGrantData(read.data, cliSignedIn)
  return { ok: false, reason: 'unsupported' }
}

/**
 * Host-internal read of a local CLI OAuth grant. Callers MUST write the grant
 * directly to `ctx.credentials.modifyRecord` and never return or log its payload.
 * @param {string} agentId
 * @param {{ home?: string, env?: Record<string, string|undefined>, fsImpl?: typeof fs, cliSignedIn?: boolean }} [options]
 * @returns {{ ok: true, grant: { kind: 'grant', payload: Record<string, unknown> }, source: 'file', expiresAt: number } | { ok: false, reason: string }}
 */
export function readLocalCliOAuthGrant(agentId, options = {}) {
  const fsImpl = options.fsImpl || fs
  const env = options.env || process.env
  const home = options.home || env.HOME || os.homedir()
  const cliSignedIn = options.cliSignedIn === true
  const target = resolveCliCredentialTarget(agentId, { home, env })
  if (!target.ok) return target
  const read = readSafeJsonFile(target.filePath, target.allowedRoots, fsImpl)
  return parseReadResult(target.kind, read, cliSignedIn)
}

/**
 * Async Host-internal read of a local CLI OAuth grant using `fs.promises` so
 * runtime request paths never block the Host main thread. Callers MUST write
 * the grant directly to `ctx.credentials.modifyRecord` and never return or log its payload.
 * @param {string} agentId
 * @param {{ home?: string, env?: Record<string, string|undefined>, fsPromisesImpl?: typeof fs.promises, cliSignedIn?: boolean }} [options]
 * @returns {Promise<{ ok: true, grant: { kind: 'grant', payload: Record<string, unknown> }, source: 'file', expiresAt: number } | { ok: false, reason: string }>}
 */
export async function readLocalCliOAuthGrantAsync(agentId, options = {}) {
  const fsPromisesImpl = options.fsPromisesImpl || fs.promises
  const env = options.env || process.env
  const home = options.home || env.HOME || os.homedir()
  const cliSignedIn = options.cliSignedIn === true
  const target = resolveCliCredentialTarget(agentId, { home, env })
  if (!target.ok) return target
  const read = await readSafeJsonFileAsync(target.filePath, target.allowedRoots, fsPromisesImpl)
  return parseReadResult(target.kind, read, cliSignedIn)
}

function grantExpiresMs(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

/**
 * Decide whether a freshly read local CLI OAuth grant should replace the
 * currently stored grant for a CLI-owned route. Enforces complete OAuth
 * payload shape, strict account isolation when an accountId is present, and
 * monotonic freshness so a strictly fresher stored grant is never downgraded.
 * @param {unknown} current
 * @param {unknown} candidate
 * @param {{ forceOnAuthFailure?: boolean, now?: number }} [options]
 * @returns {boolean}
 */
export function shouldAdoptLocalCliGrant(current, candidate, { forceOnAuthFailure = false, now = Date.now() } = {}) {
  if (!current || typeof current !== 'object' || current.kind !== 'grant') return false
  if (!candidate || typeof candidate !== 'object' || candidate.kind !== 'grant') return false
  const currentPayload = current.payload
  const candidatePayload = candidate.payload
  if (!currentPayload || typeof currentPayload !== 'object' || currentPayload.type !== 'oauth') return false
  if (!candidatePayload || typeof candidatePayload !== 'object' || candidatePayload.type !== 'oauth') return false

  const candidateAccess = nonEmptyString(candidatePayload.access)
  const candidateRefresh = nonEmptyString(candidatePayload.refresh)
  if (!candidateAccess || !candidateRefresh) return false

  const currentAccess = nonEmptyString(currentPayload.access)
  const currentRefresh = nonEmptyString(currentPayload.refresh)
  const currentExpires = grantExpiresMs(currentPayload.expires)
  const candidateExpires = grantExpiresMs(candidatePayload.expires)

  if (currentAccess === candidateAccess && currentRefresh === candidateRefresh && currentExpires === candidateExpires) {
    return false
  }

  const currentAccountId = nonEmptyString(currentPayload.accountId)
  const candidateAccountId = nonEmptyString(candidatePayload.accountId)
  if (currentAccountId || candidateAccountId) {
    if (currentAccountId !== candidateAccountId) return false
  }

  if (!forceOnAuthFailure) {
    return candidateExpires > 0 && candidateExpires > currentExpires
  }

  if (currentAccess === candidateAccess && currentRefresh === candidateRefresh) {
    return false
  }
  return candidateExpires > currentExpires
    || (candidateExpires >= currentExpires && candidateExpires > now)
    || (candidateExpires === 0 && currentExpires <= now)
}

/**
 * Public, secret-free inspection of whether a local CLI's credentials can be
 * imported via Route 2. Token values never leave `readLocalCliOAuthGrant`.
 * @param {string} agentId
 * @param {{ home?: string, env?: Record<string, string|undefined>, fsImpl?: typeof fs, cliSignedIn?: boolean }} [options]
 * @returns {{ supported: boolean, importable: boolean, source: 'file' | 'none', reason: string, expiresAt?: number }}
 */
export function inspectLocalCliCredential(agentId, options = {}) {
  const spec = subscriptionSpecFor(agentId)
  if (!spec) {
    return { supported: false, importable: false, source: 'none', reason: 'unsupported' }
  }
  const parsed = readLocalCliOAuthGrant(agentId, options)
  if (parsed.ok) {
    return {
      supported: true,
      importable: true,
      source: parsed.source,
      reason: 'file',
      ...(parsed.expiresAt > 0 ? { expiresAt: parsed.expiresAt } : {}),
    }
  }
  return {
    supported: true,
    importable: false,
    source: 'none',
    reason: parsed.reason,
  }
}
