import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import { SocialError, isSidecarOfflineError, normalizeCoreLaunchError } from '../errors.js'
import { redactAny, redactLogLine, redactUrlCredentials } from '../redact.js'
import {
  deriveLaunchKeys,
  enrol,
  generateOrgKey,
  openProxyCredentials,
  rewrapBundleKey,
  rewrapDataKey,
  sealProxyCredentials,
  unlockOrgKey,
  verifyCode,
  wrapCookieKey,
  wrapForMember,
} from './team-crypto.js'

const LOCK_TTL_SECONDS = 300

async function writeJsonAtomic(filePath, doc, logger) {
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 })
  const tmp = `${filePath}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 8)}.tmp`
  await writeFile(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 })
  try {
    await rename(tmp, filePath)
  } catch (err) {
    await rm(tmp, { force: true }).catch((rmErr) => {
      logger?.warn?.('omnimux-social: temp file cleanup failed', { error: rmErr?.message })
    })
    throw err
  }
}

function normaliseServerUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new SocialError('invalid-input', 'Team Server URL is required')
  }
  let parsed
  try {
    parsed = new URL(raw.trim())
  } catch (err) {
    throw new SocialError('invalid-input', `Invalid Team Server URL: ${err?.message || raw}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SocialError('invalid-input', 'Team Server URL must use https:// or http://')
  }
  return parsed.toString().replace(/\/+$/, '')
}

/**
 * E2EE Team Server client aligned with `v0.5.5` wire contracts:
 * - Honors `cfg.rememberOrgKey` on disk hydration (`team-session.json`)
 * - Fix #2: `shareLocalProfile` queries `proxies.list` when `localProfile.proxy === null && localProfile.proxy_id`,
 *   extracts inline URL credentials (`url`/`endpoint`/`server`) and `rotate_url`/`rotateUrl`, seals via `sealProxyCredentials`, and zeroes plaintext
 * - Fix #3: `activeLocks` atomically persisted (`0o600`) to `team-locks.json`, hydrated & pruned on startup,
 *   updated on `stopTeamProfile` & `disconnect`, and best-effort remotely unlocked on `dispose`.
 */
export function createTeamClient(opts) {
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch
  const logger = opts.logger
  const activeLocks = new Map()
  let hydrated = false

  async function callIpc(method, params = {}, callOpts = {}) {
    const beforeStatus = typeof opts.ensureSidecarRunning === 'function'
      ? await opts.ensureSidecarRunning()
      : null
    const callGen = beforeStatus?.generation
    try {
      return await opts.ipcClient.call(method, params, callOpts)
    } catch (err) {
      if (!isSidecarOfflineError(err) || typeof opts.ensureSidecarRunning !== 'function') {
        throw err
      }
      opts.onSidecarOffline?.(err.message, { expectedGeneration: callGen })
      const recovered = await opts.ensureSidecarRunning()
      const retryGen = recovered?.generation
      try {
        return await opts.ipcClient.call(method, params, callOpts)
      } catch (retryErr) {
        if (isSidecarOfflineError(retryErr)) {
          opts.onSidecarOffline?.(retryErr.message, { expectedGeneration: retryGen })
        }
        throw retryErr
      }
    }
  }

  let session = {
    serverUrl: null,
    token: null,
    email: null,
    role: null,
    memberId: null,
    orgId: null,
    orgName: null,
    keyGeneration: 1,
    publicKeyB64: null,
    verifyCode: null,
    secretKey: null,
    orgKey: null,
    kdfSaltB64: null,
    wrappedPrivateKeyB64: null,
    wrappedOrkB64: null,
  }

  function clearSecrets() {
    if (session.secretKey) session.secretKey.fill(0)
    if (session.orgKey) session.orgKey.fill(0)
    session = {
      serverUrl: null,
      token: null,
      email: null,
      role: null,
      memberId: null,
      orgId: null,
      orgName: null,
      keyGeneration: 1,
      publicKeyB64: null,
      verifyCode: null,
      secretKey: null,
      orgKey: null,
      kdfSaltB64: null,
      wrappedPrivateKeyB64: null,
      wrappedOrkB64: null,
    }
  }

  function pruneExpiredLocks(now = Date.now()) {
    let changed = false
    for (const [profileId, info] of activeLocks.entries()) {
      if (typeof info?.expiresAt === 'number' && info.expiresAt <= now) {
        activeLocks.delete(profileId)
        changed = true
      }
    }
    return changed
  }

  async function persistLocks() {
    if (!opts.paths?.teamLocksFile) return
    pruneExpiredLocks()
    const entries = {}
    for (const [profileId, info] of activeLocks.entries()) {
      entries[profileId] = {
        lockToken: info.lockToken,
        expiresAt: info.expiresAt,
        serverUrl: info.serverUrl || null,
      }
    }
    await writeJsonAtomic(opts.paths.teamLocksFile, { version: 1, locks: entries }, logger)
  }

  async function hydrateFromDisk() {
    if (hydrated) {
      if (pruneExpiredLocks()) await persistLocks()
      return
    }
    hydrated = true

    const cfg = await opts.configStore.load()
    const rememberOrgKey = Boolean(cfg.rememberOrgKey)

    try {
      const rawSession = await readFile(opts.paths.teamSessionFile, 'utf8')
      const doc = JSON.parse(rawSession)
      session = {
        ...session,
        serverUrl: doc.serverUrl || null,
        token: doc.token || null,
        email: doc.email || null,
        role: doc.role || null,
        memberId: doc.memberId || null,
        orgId: doc.orgId || null,
        orgName: doc.orgName || null,
        keyGeneration: Number(doc.keyGeneration || 1),
        publicKeyB64: doc.publicKeyB64 || null,
        verifyCode: doc.verifyCode || null,
        kdfSaltB64: doc.kdfSaltB64 || null,
        wrappedPrivateKeyB64: doc.wrappedPrivateKeyB64 || null,
        wrappedOrkB64: doc.wrappedOrkB64 || null,
        orgKey: rememberOrgKey && doc.orgKeyB64 ? Buffer.from(doc.orgKeyB64, 'base64') : null,
      }
    } catch (err) {
      if (err?.code !== 'ENOENT') {
        logger?.warn?.('omnimux-social: failed hydrating team-session.json', {
          error: redactLogLine(err instanceof Error ? err.message : String(err)),
        })
      }
    }

    if (opts.paths?.teamLocksFile) {
      try {
        const rawLocks = await readFile(opts.paths.teamLocksFile, 'utf8')
        const lockDoc = JSON.parse(rawLocks)
        const locksObj = lockDoc?.locks && typeof lockDoc.locks === 'object' ? lockDoc.locks : {}
        const now = Date.now()
        let droppedExpired = false
        for (const [profileId, info] of Object.entries(locksObj)) {
          if (!info || typeof info !== 'object') continue
          const expiresAt = Number(info.expiresAt || 0)
          if (expiresAt > now && typeof info.lockToken === 'string' && info.lockToken) {
            activeLocks.set(profileId, {
              lockToken: info.lockToken,
              expiresAt,
              serverUrl: info.serverUrl || session.serverUrl || null,
            })
          } else {
            droppedExpired = true
          }
        }
        if (droppedExpired) await persistLocks()
      } catch (err) {
        if (err?.code !== 'ENOENT') {
          logger?.warn?.('omnimux-social: failed hydrating team-locks.json', {
            error: redactLogLine(err instanceof Error ? err.message : String(err)),
          })
        }
      }
    }
  }

  async function persistSession(rememberOrgKey = false) {
    const payload = {
      serverUrl: session.serverUrl,
      token: session.token,
      email: session.email,
      role: session.role,
      memberId: session.memberId,
      orgId: session.orgId,
      orgName: session.orgName,
      keyGeneration: session.keyGeneration,
      publicKeyB64: session.publicKeyB64,
      verifyCode: session.verifyCode,
      kdfSaltB64: session.kdfSaltB64,
      wrappedPrivateKeyB64: session.wrappedPrivateKeyB64,
      wrappedOrkB64: session.wrappedOrkB64,
      ...(rememberOrgKey && session.orgKey ? { orgKeyB64: session.orgKey.toString('base64') } : {}),
    }
    await writeJsonAtomic(opts.paths.teamSessionFile, payload, logger)
  }

  async function apiRequest(serverUrl, method, path, body, authToken) {
    if (typeof fetchImpl !== 'function') {
      throw new SocialError('team-offline', 'Global fetch is unavailable')
    }
    const url = `${normaliseServerUrl(serverUrl)}${path}`
    const headers = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    if (authToken) headers.Authorization = `Bearer ${authToken}`

    let res
    try {
      res = await fetchImpl(url, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      })
    } catch (err) {
      throw new SocialError('team-offline', `Cannot reach Team Server: ${err instanceof Error ? err.message : String(err)}`)
    }

    const text = await res.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch (err) {
        if (!res.ok) throw new SocialError('team-error', `Team Server HTTP ${res.status}`, { status: res.status })
        throw new SocialError('team-error', `Invalid JSON from Team Server: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    if (!res.ok) {
      const msg = data?.error || data?.message || `Team Server HTTP ${res.status}`
      const code =
        res.status === 401
          ? data?.totp_required ? 'totp-required' : 'unauthorized'
          : res.status === 403
            ? 'forbidden'
            : res.status === 404
              ? 'not-found'
              : res.status === 409
                ? 'profile-locked'
                : 'team-error'
      throw new SocialError(code, String(msg), {
        status: res.status,
        ...(data && typeof data === 'object' ? redactAny(data) : {}),
      })
    }
    return data
  }

  function requireSignedIn() {
    if (!session.serverUrl || !session.token) {
      throw new SocialError('unauthorized', 'Not signed in to a Team Server')
    }
  }

  function requireOrgKey() {
    requireSignedIn()
    if (!session.orgKey) {
      throw new SocialError('team-locked', 'Organization Root Key (ORK) is locked')
    }
  }

  async function releaseAllLocksBestEffort() {
    const serverUrl = session.serverUrl
    const token = session.token
    for (const [profileId, info] of activeLocks.entries()) {
      const targetServer = info?.serverUrl || serverUrl
      if (targetServer && token && info?.lockToken) {
        await apiRequest(
          targetServer,
          'POST',
          `/v1/profiles/${encodeURIComponent(profileId)}/unlock`,
          { lock_token: info.lockToken },
          token,
        ).catch((err) => {
          logger?.warn?.('omnimux-social: failed releasing team lock', { profileId, error: err?.message })
        })
      }
    }
    activeLocks.clear()
  }

  async function getStatus() {
    await hydrateFromDisk()
    const cfg = await opts.configStore.load()
    return {
      configuredServerUrl: session.serverUrl || cfg.teamServerUrl || null,
      signedIn: Boolean(session.serverUrl && session.token),
      hasOrgKey: Boolean(session.orgKey),
      pendingHandover: Boolean(session.serverUrl && session.token && !session.orgKey && !session.wrappedOrkB64),
      email: session.email,
      role: session.role,
      memberId: session.memberId,
      orgId: session.orgId,
      orgName: session.orgName,
      keyGeneration: session.keyGeneration,
      verifyCode: session.verifyCode,
      rememberOrgKey: Boolean(cfg.rememberOrgKey),
      activeLocks: [...activeLocks.entries()].map(([profileId, info]) => ({
        profileId,
        expiresAt: info.expiresAt,
      })),
    }
  }

  async function probeServer(serverUrl) {
    const base = normaliseServerUrl(serverUrl)
    const health = await apiRequest(base, 'GET', '/v1/health')
    return { ok: true, serverUrl: base, health: redactAny(health) }
  }

  async function finishLogin(base, payload, password, rememberOrgKey) {
    const token = payload?.token || payload?.session_token
    if (!token) throw new SocialError('team-error', 'Team Server login response omitted token')
    const keyGen = Number(payload.key_generation ?? payload.org?.key_generation ?? 1)
    await opts.configStore.assertAndRecordOrkGeneration(base, keyGen)

    let unlocked = null
    if (payload.kdf_salt && payload.wrapped_private_key) {
      unlocked = await unlockOrgKey({
        password,
        kdfSaltB64: payload.kdf_salt,
        wrappedPrivateKeyB64: payload.wrapped_private_key,
        wrappedOrkB64: payload.wrapped_ork || null,
        kdfOpts: opts.kdfOpts,
      })
    }

    clearSecrets()
    session = {
      serverUrl: base,
      token,
      email: payload.email || payload.member?.email || null,
      role: payload.role || payload.member?.role || 'member',
      memberId: payload.member_id || payload.member?.id || null,
      orgId: payload.org_id || payload.org?.id || null,
      orgName: payload.org_name || payload.org?.name || null,
      keyGeneration: keyGen,
      publicKeyB64: unlocked?.publicKeyB64 || payload.public_key || null,
      verifyCode: unlocked?.verifyCode || (payload.public_key ? verifyCode(payload.public_key) : null),
      secretKey: unlocked?.secretKey || null,
      orgKey: unlocked?.orgKey || null,
      kdfSaltB64: payload.kdf_salt || null,
      wrappedPrivateKeyB64: payload.wrapped_private_key || null,
      wrappedOrkB64: payload.wrapped_ork || null,
    }

    const remember = rememberOrgKey !== undefined
      ? Boolean(rememberOrgKey)
      : Boolean((await opts.configStore.load()).rememberOrgKey)
    await opts.configStore.update({ teamServerUrl: base, rememberOrgKey: remember })
    await persistSession(remember)
    return { ok: true, status: await getStatus() }
  }

  async function login({ serverUrl, email, password, totp, rememberOrgKey }) {
    await hydrateFromDisk()
    const base = normaliseServerUrl(serverUrl || (await opts.configStore.load()).teamServerUrl)
    if (!email || !password) throw new SocialError('invalid-input', 'Email and password are required')
    const res = await apiRequest(base, 'POST', '/v1/auth/login', {
      email: String(email).trim(),
      password: String(password),
      ...(totp ? { totp: String(totp).trim() } : {}),
    })
    if (res?.totp_required && res?.challenge_token) {
      if (!totp) return { ok: false, totpRequired: true, message: 'TOTP verification code is required' }
      const totpRes = await apiRequest(base, 'POST', '/v1/auth/login/totp', {
        challenge_token: res.challenge_token,
        code: String(totp).trim(),
      })
      return finishLogin(base, totpRes, password, rememberOrgKey)
    }
    return finishLogin(base, res, password, rememberOrgKey)
  }

  async function signupWithInvite({ serverUrl, inviteToken, email, password, name }) {
    const base = normaliseServerUrl(serverUrl)
    if (!inviteToken || !email || !password) {
      throw new SocialError('invalid-input', 'inviteToken, email, and password are required')
    }
    const enrolled = await enrol(password, { createOrgKey: false, kdfOpts: opts.kdfOpts })
    try {
      const res = await apiRequest(base, 'POST', '/v1/auth/signup', {
        invite_token: String(inviteToken).trim(),
        email: String(email).trim(),
        password: String(password),
        ...(name ? { name: String(name).trim() } : {}),
        kdf_salt: enrolled.kdfSaltB64,
        public_key: enrolled.publicKeyB64,
        wrapped_private_key: enrolled.wrappedPrivateKeyB64,
      })
      clearSecrets()
      session = {
        serverUrl: base,
        token: res?.token || res?.session_token || null,
        email: String(email).trim(),
        role: res?.role || 'member',
        memberId: res?.member_id || res?.member?.id || null,
        orgId: res?.org_id || res?.org?.id || null,
        orgName: res?.org_name || res?.org?.name || null,
        keyGeneration: Number(res?.key_generation || 1),
        publicKeyB64: enrolled.publicKeyB64,
        verifyCode: enrolled.verifyCode,
        secretKey: Buffer.from(enrolled.secretKey),
        orgKey: null,
        kdfSaltB64: enrolled.kdfSaltB64,
        wrappedPrivateKeyB64: enrolled.wrappedPrivateKeyB64,
        wrappedOrkB64: null,
      }
      await opts.configStore.update({ teamServerUrl: base })
      if (session.token) await persistSession(false)
      return { ok: true, verifyCode: enrolled.verifyCode, status: await getStatus() }
    } finally {
      enrolled.secretKey.fill(0)
    }
  }

  async function unlockSessionWithPassword(password) {
    await hydrateFromDisk()
    requireSignedIn()
    try {
      const me = await apiRequest(session.serverUrl, 'GET', '/v1/auth/me', undefined, session.token)
      if (me && typeof me === 'object') {
        session.kdfSaltB64 = me.kdf_salt || session.kdfSaltB64
        session.wrappedPrivateKeyB64 = me.wrapped_private_key || session.wrappedPrivateKeyB64
        if (me.wrapped_ork !== undefined) session.wrappedOrkB64 = me.wrapped_ork
        const rawKeyGen = me.key_generation ?? me.org?.key_generation
        if (rawKeyGen !== undefined && rawKeyGen !== null) {
          const meKeyGen = Number(rawKeyGen)
          await opts.configStore.assertAndRecordOrkGeneration(session.serverUrl, meKeyGen)
          session.keyGeneration = meKeyGen
        }
      }
    } catch (err) {
      if (err instanceof SocialError && ['unauthorized', 'forbidden', 'rollback-detected', 'invalid-input'].includes(err.code)) {
        throw err
      }
      logger?.warn?.('omnimux-social: /v1/auth/me refresh failed during unlock', {
        error: redactLogLine(err instanceof Error ? err.message : String(err)),
      })
    }
    if (!session.kdfSaltB64 || !session.wrappedPrivateKeyB64) {
      throw new SocialError('team-error', 'Account key material is unavailable from server')
    }
    const unlocked = await unlockOrgKey({
      password,
      kdfSaltB64: session.kdfSaltB64,
      wrappedPrivateKeyB64: session.wrappedPrivateKeyB64,
      wrappedOrkB64: session.wrappedOrkB64,
      kdfOpts: opts.kdfOpts,
    })
    if (session.secretKey) session.secretKey.fill(0)
    if (session.orgKey) session.orgKey.fill(0)
    session.secretKey = unlocked.secretKey
    session.orgKey = unlocked.orgKey
    session.publicKeyB64 = unlocked.publicKeyB64
    session.verifyCode = unlocked.verifyCode
    const cfg = await opts.configStore.load()
    await persistSession(Boolean(cfg.rememberOrgKey))
    return { ok: true, status: await getStatus() }
  }

  async function disconnect() {
    await hydrateFromDisk()
    await releaseAllLocksBestEffort()
    if (session.serverUrl && session.token) {
      await apiRequest(session.serverUrl, 'POST', '/v1/auth/logout', {}, session.token).catch((err) => {
        logger?.warn?.('omnimux-social: team logout failed during disconnect', { error: err?.message })
      })
    }
    clearSecrets()
    await rm(opts.paths.teamSessionFile, { force: true }).catch((err) => {
      logger?.warn?.('omnimux-social: failed removing team-session.json', { error: err?.message })
    })
    if (opts.paths?.teamLocksFile) {
      await rm(opts.paths.teamLocksFile, { force: true }).catch((err) => {
        logger?.warn?.('omnimux-social: failed removing team-locks.json', { error: err?.message })
      })
    }
    return { ok: true, status: await getStatus() }
  }

  async function listProjects() {
    await hydrateFromDisk()
    requireSignedIn()
    const data = await apiRequest(session.serverUrl, 'GET', '/v1/projects', undefined, session.token)
    return { ok: true, projects: redactAny(Array.isArray(data) ? data : data?.projects || []) }
  }

  async function createProject({ name, description }) {
    await hydrateFromDisk()
    requireSignedIn()
    if (!name || !String(name).trim()) throw new SocialError('invalid-input', 'Project name is required')
    const data = await apiRequest(
      session.serverUrl,
      'POST',
      '/v1/projects',
      { name: String(name).trim(), ...(description ? { description: String(description) } : {}) },
      session.token,
    )
    return { ok: true, project: redactAny(data) }
  }

  async function listProfiles(projectId) {
    await hydrateFromDisk()
    requireSignedIn()
    const query = projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''
    const data = await apiRequest(session.serverUrl, 'GET', `/v1/profiles${query}`, undefined, session.token)
    return { ok: true, profiles: redactAny(Array.isArray(data) ? data : data?.profiles || []) }
  }

  async function listMembers() {
    await hydrateFromDisk()
    requireSignedIn()
    const data = await apiRequest(session.serverUrl, 'GET', '/v1/members', undefined, session.token)
    const members = (Array.isArray(data) ? data : data?.members || []).map((m) => ({
      ...redactAny(m),
      verifyCode: m?.public_key ? verifyCode(m.public_key) : null,
    }))
    return { ok: true, members }
  }

  async function handoverKey({ memberId, memberPublicKeyB64, expectedVerifyCode }) {
    await hydrateFromDisk()
    requireOrgKey()
    if (!memberId || !memberPublicKeyB64) throw new SocialError('invalid-input', 'memberId and memberPublicKeyB64 are required')
    if (typeof expectedVerifyCode !== 'string' || !expectedVerifyCode.trim()) {
      throw new SocialError('invalid-input', 'expectedVerifyCode is required')
    }
    const computedCode = verifyCode(memberPublicKeyB64)
    if (expectedVerifyCode.trim() !== computedCode) {
      throw new SocialError('conflict', `Verify code mismatch: expected ${expectedVerifyCode.trim()}, computed ${computedCode}`)
    }
    const wrappedOrk = wrapForMember(session.orgKey, memberPublicKeyB64)
    const data = await apiRequest(
      session.serverUrl,
      'POST',
      `/v1/members/${encodeURIComponent(memberId)}/key`,
      { wrapped_ork: wrappedOrk, key_generation: session.keyGeneration || 1 },
      session.token,
    )
    return { ok: true, verifyCode: computedCode, result: redactAny(data) }
  }

  async function rotateOrgKey() {
    await hydrateFromDisk()
    requireOrgKey()
    if (session.role !== 'admin') throw new SocialError('forbidden', 'Only org admins can rotate the ORK')
    const oldOrk = Buffer.from(session.orgKey)
    const newOrk = generateOrgKey()
    try {
      const prep = await apiRequest(session.serverUrl, 'GET', '/v1/org/rotation-material', undefined, session.token)
      const members = Array.isArray(prep?.members) ? prep.members : []
      const proxies = Array.isArray(prep?.proxies) ? prep.proxies : []
      const profiles = Array.isArray(prep?.profiles) ? prep.profiles : []
      const bundles = Array.isArray(prep?.bundles) ? prep.bundles : []

      const cfgBefore = await opts.configStore.load()
      const genKey = String(session.serverUrl || '').replace(/\/+$/, '').toLowerCase()
      const seenGen = Number(cfgBefore.orkGenerations?.[genKey] || 0)
      const currentGen = Math.max(seenGen, Number(session.keyGeneration || 0))
      const rawNextGen = prep?.next_generation ?? currentGen + 1
      const nextGeneration = Number(rawNextGen)
      if (!Number.isInteger(nextGeneration) || nextGeneration <= currentGen) {
        throw new SocialError(
          'rollback-detected',
          `Refusing ORK rotation to non-advancing generation ${String(rawNextGen)} (current ${currentGen})`,
          { current: currentGen, received: rawNextGen, serverUrl: session.serverUrl },
        )
      }

      const memberKeys = members
        .filter((m) => m?.id && m?.public_key)
        .map((m) => ({
          member_id: m.id,
          wrapped_ork: wrapForMember(newOrk, m.public_key),
        }))
      const proxyDeks = proxies
        .filter((p) => p?.id && p?.wrapped_dek)
        .map((p) => ({
          proxy_id: p.id,
          wrapped_dek: rewrapDataKey(oldOrk, newOrk, p.wrapped_dek),
        }))
      const cookieKeys = profiles
        .filter((p) => p?.id)
        .map((p) => {
          const sourceWrapped = p.wrapped_cookie_key || wrapCookieKey(oldOrk, p.id)
          return {
            profile_id: p.id,
            wrapped_cookie_key: rewrapDataKey(oldOrk, newOrk, sourceWrapped),
          }
        })
      const bundleKeys = bundles
        .filter((b) => b?.id && typeof b?.bundle_key === 'string')
        .map((b) => ({
          bundle_id: b.id,
          bundle_key: rewrapBundleKey(oldOrk, newOrk, b.bundle_key),
        }))

      const res = await apiRequest(
        session.serverUrl,
        'POST',
        '/v1/org/rotate-key',
        {
          key_generation: nextGeneration,
          members: memberKeys,
          proxies: proxyDeks,
          profiles: cookieKeys,
          bundles: bundleKeys,
        },
        session.token,
      )

      const selfWrappedOrk =
        memberKeys.find((m) => session.memberId && m.member_id === session.memberId)?.wrapped_ork ||
        (session.publicKeyB64 ? wrapForMember(newOrk, session.publicKeyB64) : null)

      session.orgKey.fill(0)
      session.orgKey = Buffer.from(newOrk)
      session.keyGeneration = nextGeneration
      if (selfWrappedOrk) {
        session.wrappedOrkB64 = selfWrappedOrk
      }
      await opts.configStore.assertAndRecordOrkGeneration(session.serverUrl, nextGeneration)
      const cfg = await opts.configStore.load()
      await persistSession(Boolean(cfg.rememberOrgKey))
      return {
        ok: true,
        keyGeneration: nextGeneration,
        rewrappedMembers: memberKeys.length,
        rewrappedProxies: proxyDeks.length,
        rewrappedProfiles: cookieKeys.length,
        rewrappedBundles: bundleKeys.length,
        result: redactAny(res),
      }
    } finally {
      oldOrk.fill(0)
      newOrk.fill(0)
    }
  }

  async function launchTeamProfile({ profileId, force = false, cdp = false, background = false }) {
    await hydrateFromDisk()
    requireOrgKey()
    if (!profileId || !String(profileId).trim()) {
      throw new SocialError('invalid-input', 'profileId is required')
    }
    const cfg = await opts.configStore.load()
    const grant = await apiRequest(
      session.serverUrl,
      'POST',
      `/v1/profiles/${encodeURIComponent(profileId)}/lock`,
      {
        machine_id: cfg.machineId || 'local',
        machine_name: hostname(),
        ttl_seconds: LOCK_TTL_SECONDS,
        force: Boolean(force),
      },
      session.token,
    )

    const lockToken = grant?.lock_token || grant?.token
    if (!lockToken) {
      throw new SocialError('team-error', 'Team Server lock response did not include lock_token')
    }

    const ttlMs = (Number(grant?.ttl_seconds) || LOCK_TTL_SECONDS) * 1000
    const expiresAt = grant?.expires_at ? Date.parse(grant.expires_at) || Date.now() + ttlMs : Date.now() + ttlMs
    activeLocks.set(profileId, { lockToken, expiresAt, serverUrl: session.serverUrl })
    await persistLocks()

    const generation = Number(grant.key_generation ?? session.keyGeneration ?? 1)
    try {
      await opts.configStore.assertAndRecordOrkGeneration(session.serverUrl, generation)

      let profileSpec = grant.spec && typeof grant.spec === 'object' ? { ...grant.spec } : { id: profileId }
      const dek = grant.wrapped_dek || grant.wrapped_proxy_dek
      const enc = grant.credentials_enc || grant.proxy_credentials_enc
      if (dek && enc) {
        const creds = openProxyCredentials(session.orgKey, dek, enc)
        profileSpec = {
          ...profileSpec,
          proxy: {
            ...(profileSpec.proxy && typeof profileSpec.proxy === 'object' ? profileSpec.proxy : {}),
            ...creds,
          },
        }
      }

      const keys = deriveLaunchKeys({
        orgKey: session.orgKey,
        profileId,
        wrappedCookieKeyB64: grant.wrapped_cookie_key || null,
      })

      const launched = await callIpc(
        'profile.launch',
        {
          id: profileId,
          server: { url: session.serverUrl, token: session.token },
          lock_token: lockToken,
          profile: profileSpec,
          profile_key: keys.profileKeyHex,
          cookie_key: keys.cookieKeyHex,
          key_generation: generation,
          cdp: Boolean(cdp),
          background: Boolean(background),
        },
        { timeoutMs: opts.launchTimeoutMs ?? 45_000 },
      )

      return {
        ok: true,
        profileId,
        lockAcquired: true,
        keyGeneration: generation,
        expiresAt,
        launch: redactAny(launched),
      }
    } catch (err) {
      await apiRequest(
        session.serverUrl,
        'POST',
        `/v1/profiles/${encodeURIComponent(profileId)}/unlock`,
        { lock_token: lockToken },
        session.token,
      ).catch((relErr) => {
        logger?.warn?.('omnimux-social: failed releasing lock after launch failure', { error: relErr?.message })
      })
      activeLocks.delete(profileId)
      await persistLocks()
      const mapped = normalizeCoreLaunchError(err)
      if (mapped instanceof SocialError) throw mapped
      throw err
    }
  }

  async function stopTeamProfile({ profileId }) {
    await hydrateFromDisk()
    requireSignedIn()
    if (!profileId) throw new SocialError('invalid-input', 'profileId is required')
    const stopGen = opts.getSidecarGeneration?.()
    const stopRes = await opts.ipcClient.call('profile.stop', { id: profileId }).catch((err) => {
      if (isSidecarOfflineError(err)) {
        opts.onSidecarOffline?.(
          err.message,
          stopGen !== undefined ? { expectedGeneration: stopGen } : undefined,
        )
        return null
      }
      throw err
    })
    const existing = activeLocks.get(profileId)
    if (existing?.lockToken) {
      await apiRequest(
        existing.serverUrl || session.serverUrl,
        'POST',
        `/v1/profiles/${encodeURIComponent(profileId)}/unlock`,
        { lock_token: existing.lockToken },
        session.token,
      ).catch((relErr) => {
        logger?.warn?.('omnimux-social: unlock after stop warning', { profileId, error: relErr?.message })
      })
      activeLocks.delete(profileId)
      await persistLocks()
    }
    return { ok: true, profileId, stopped: redactAny(stopRes) }
  }

  async function shareLocalProfile({ localProfileId, projectId, name }) {
    await hydrateFromDisk()
    requireOrgKey()
    if (!localProfileId) throw new SocialError('invalid-input', 'localProfileId is required')
    const listRes = await callIpc('profiles.list', {})
    const allLocal = Array.isArray(listRes) ? listRes : listRes?.profiles || []
    const localProfile = allLocal.find((p) => p && p.id === localProfileId) || null
    if (!localProfile || typeof localProfile !== 'object') {
      throw new SocialError('not-found', `Local profile "${localProfileId}" not found`)
    }

    const spec = { ...localProfile }
    // Fix #2: resolve proxy_id via proxies.list when localProfile.proxy is null
    let resolvedProxy = spec.proxy && typeof spec.proxy === 'object' ? { ...spec.proxy } : null
    if (!resolvedProxy && spec.proxy_id) {
      const proxiesRes = await callIpc('proxies.list', {})
      const allProxies = Array.isArray(proxiesRes) ? proxiesRes : proxiesRes?.proxies || []
      const match = allProxies.find((px) => px && px.id === spec.proxy_id) || null
      if (match && typeof match === 'object') resolvedProxy = { ...match }
    }

    let sealedProxy = null
    if (resolvedProxy) {
      let inlineUser = null
      let inlinePass = null
      for (const urlField of ['url', 'endpoint', 'server']) {
        if (typeof resolvedProxy[urlField] === 'string' && resolvedProxy[urlField]) {
          const match = resolvedProxy[urlField].match(/^(?:https?|socks5h?|socks4a?):\/\/([^/\s:@]+):([^/\s@]+)@/i)
          if (match) {
            try {
              inlineUser = inlineUser || decodeURIComponent(match[1])
              inlinePass = inlinePass || decodeURIComponent(match[2])
            } catch {
              inlineUser = inlineUser || match[1]
              inlinePass = inlinePass || match[2]
            }
            resolvedProxy[urlField] = redactUrlCredentials(resolvedProxy[urlField])
          }
        }
      }
      const rawPassword = resolvedProxy.password || inlinePass || null
      const rawRotateUrl = resolvedProxy.rotate_url || resolvedProxy.rotateUrl || null
      if (rawPassword || rawRotateUrl || resolvedProxy.host) {
        sealedProxy = sealProxyCredentials(session.orgKey, {
          kind: resolvedProxy.kind || 'http',
          host: resolvedProxy.host || null,
          port: resolvedProxy.port || null,
          username: resolvedProxy.username || inlineUser || null,
          password: rawPassword,
          rotate_url: rawRotateUrl,
        })
      }
      resolvedProxy.password = null
      resolvedProxy.rotate_url = null
      if ('rotateUrl' in resolvedProxy) resolvedProxy.rotateUrl = null
      spec.proxy = resolvedProxy
    }

    const created = await apiRequest(
      session.serverUrl,
      'POST',
      '/v1/profiles',
      {
        name: name || spec.name || localProfileId,
        project_id: projectId || spec.project_id || null,
        spec,
        wrapped_cookie_key: wrapCookieKey(session.orgKey, localProfileId),
        ...(sealedProxy
          ? {
              wrapped_dek: sealedProxy.wrappedDekB64,
              credentials_enc: sealedProxy.credentialsEncB64,
            }
          : {}),
      },
      session.token,
    )
    return { ok: true, profile: redactAny(created) }
  }

  async function listAuditLogs({ profileId, limit = 50 } = {}) {
    await hydrateFromDisk()
    requireSignedIn()
    const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50))
    const params = new URLSearchParams({ limit: String(safeLimit) })
    if (profileId) params.set('profile_id', profileId)
    const data = await apiRequest(session.serverUrl, 'GET', `/v1/audit?${params.toString()}`, undefined, session.token)
    return { ok: true, events: redactAny(Array.isArray(data) ? data : data?.events || data?.logs || []) }
  }

  async function dispose() {
    await releaseAllLocksBestEffort()
    if (opts.paths?.teamLocksFile) {
      await rm(opts.paths.teamLocksFile, { force: true }).catch((err) => {
        logger?.warn?.('omnimux-social: failed removing team-locks.json on dispose', { error: err?.message })
      })
    }
    clearSecrets()
  }

  return {
    getStatus,
    probeServer,
    login,
    signupWithInvite,
    unlockSessionWithPassword,
    disconnect,
    listProjects,
    createProject,
    listProfiles,
    listMembers,
    handoverKey,
    rotateOrgKey,
    launchTeamProfile,
    stopTeamProfile,
    shareLocalProfile,
    listAuditLogs,
    dispose,
  }
}
