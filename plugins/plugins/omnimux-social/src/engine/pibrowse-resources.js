import { SocialError } from '../errors.js'
import { validateUserPath } from '../paths.js'
import { redactAny, redactProfile, redactProxy } from '../redact.js'
import { asArray, normalizeProfilePayload, normalizeProxyPayload } from './pibrowse-payloads.js'
import { assertSafeProxyActionUrlResolved, assertSafeProxySniffTarget } from './proxy-url-guard.js'

/**
 * Create proxy, blocklist, extension, and mirror resource methods
 * for PiBrowseDriver.
 */
export function createPiBrowseResources({
  configStore,
  ipcClient,
  sidecar,
  logger,
  callIpc,
  markOfflineIfError,
  findLocalProfile,
  lookup,
}) {
  async function listProxies() {
    const current = sidecar.getStatus()
    if (!current.running) return { proxies: [] }
    try {
      const res = await ipcClient.call('proxies.list', {})
      return { proxies: asArray(res, 'proxies').map(redactProxy) }
    } catch (err) {
      if (markOfflineIfError(err, current.generation)) return { proxies: [] }
      throw err
    }
  }

  async function upsertProxy(body = {}) {
    let existing = null
    if (typeof body.id === 'string' && body.id.trim()) {
      const list = await callIpc('proxies.list', {})
      existing = asArray(list, 'proxies').find((p) => p && p.id === body.id.trim()) || null
    }
    const payload = normalizeProxyPayload(body, existing)
    const res = await callIpc('proxies.upsert', payload)
    const id = res?.id || payload.id
    return { ok: true, id, proxy: redactProxy({ ...payload, ...res, id }) }
  }

  async function importProxies(body = {}) {
    const text = typeof body.text === 'string'
      ? body.text.trim()
      : Array.isArray(body.lines)
        ? body.lines.map((l) => String(l).trim()).filter(Boolean).join('\n')
        : ''
    if (!text) throw new SocialError('invalid-input', 'At least one proxy line is required')
    const res = await callIpc('proxies.importMany', {
      text,
      ...(body.namePrefix ? { name_prefix: String(body.namePrefix) } : {}),
    })
    return { ok: true, result: redactAny(res) }
  }

  async function deleteProxy({ proxyId }) {
    if (!proxyId) throw new SocialError('invalid-input', 'proxyId is required')
    const profilesRes = await callIpc('profiles.list', {}).catch((err) => {
      logger?.warn?.('omnimux-social: failed checking profile references before deleteProxy', { error: err?.message })
      return []
    })
    const refs = asArray(profilesRes, 'profiles').filter(
      (p) => p?.proxy_id === proxyId || p?.proxy?.id === proxyId,
    )
    if (refs.length > 0) {
      throw new SocialError(
        'proxy-in-use',
        `Proxy "${proxyId}" is still referenced by ${refs.length} profile(s): ${refs.map((p) => p.name || p.id).join(', ')}`,
        { referencingProfileIds: refs.map((p) => p.id) },
      )
    }
    const res = await callIpc('proxies.delete', { id: proxyId })
    return { ok: true, deleted: proxyId, result: redactAny(res) }
  }

  async function checkProxy({ proxyId, action = 'check', geoipPath }) {
    if (!proxyId) throw new SocialError('invalid-input', 'proxyId is required')
    let effectiveGeoip = (await configStore.load()).geoipPath
    if (geoipPath) {
      effectiveGeoip = validateUserPath(geoipPath, { label: 'geoipPath' })
      await configStore.update({ geoipPath: effectiveGeoip })
    }
    // PiBrowse geoip::split_checker expects a bare MMDB file path (no "://" prefix).
    const checkerUrl = effectiveGeoip || undefined

    if (action === 'check') {
      const list = await callIpc('proxies.list', {})
      const found = asArray(list, 'proxies').find((p) => p && p.id === proxyId)
      if (!found) throw new SocialError('not-found', `Proxy "${proxyId}" not found`)
      const proxyUrl =
        found.url ||
        `${found.kind || found.scheme || found.protocol || 'http'}://${found.username ? `${encodeURIComponent(found.username)}:${encodeURIComponent(found.password || '')}@` : ''}${found.host}:${found.port}`
      const effChecker = checkerUrl || found.checker_url || undefined
      if (effChecker && effChecker.includes('://')) {
        await assertSafeProxyActionUrlResolved(effChecker, { label: 'checker_url', lookup })
      }
      const res = await callIpc(
        'proxies.check',
        { id: proxyId, url: proxyUrl, ...(effChecker ? { checker_url: effChecker } : {}) },
        { timeoutMs: 20_000 },
      )
      return { ok: true, action, proxyId, result: redactAny(res) }
    }
    if (action === 'diagnose') {
      if (!checkerUrl) {
        const list = await callIpc('proxies.list', {})
        const found = asArray(list, 'proxies').find((p) => p && p.id === proxyId)
        if (found?.checker_url && String(found.checker_url).includes('://')) {
          await assertSafeProxyActionUrlResolved(found.checker_url, { label: 'checker_url', lookup })
        }
      }
      const res = await callIpc(
        'proxies.diagnose',
        { id: proxyId, ...(checkerUrl ? { checker_url: checkerUrl } : {}) },
        { timeoutMs: 25_000 },
      )
      return { ok: true, action, proxyId, result: redactAny(res) }
    }
    if (action === 'rotate') {
      const list = await callIpc('proxies.list', {})
      const found = asArray(list, 'proxies').find((p) => p && p.id === proxyId)
      if (!found) throw new SocialError('not-found', `Proxy "${proxyId}" not found`)
      if (found.rotate_url) {
        await assertSafeProxyActionUrlResolved(found.rotate_url, { label: 'rotate_url', lookup })
      }
      const res = await callIpc('proxies.rotate', { id: proxyId }, { timeoutMs: 20_000 })
      return { ok: true, action, proxyId, result: redactAny(res) }
    }
    throw new SocialError('invalid-input', `Unknown proxy check action "${action}"`)
  }

  async function sniffProxy({ host, port, allowLocalLoopback = false } = {}) {
    const target = await assertSafeProxySniffTarget({ host, port, allowLocalLoopback, lookup })
    const res = await callIpc(
      'proxies.sniff',
      { host: target.host, port: target.port },
      { timeoutMs: 10_000 },
    )
    const kind = res?.kind === 'http' || res?.kind === 'socks5' ? res.kind : null
    return { ok: true, host: target.host, port: target.port, kind, localLoopback: target.localLoopback }
  }

  async function listBlocklists() {
    const current = sidecar.getStatus()
    if (!current.running) return { blocklists: [] }
    try {
      const res = await ipcClient.call('blocklists.list', {})
      return { blocklists: redactAny(asArray(res, 'blocklists')) }
    } catch (err) {
      if (markOfflineIfError(err, current.generation)) return { blocklists: [] }
      throw err
    }
  }

  async function getBlocklist({ name }) {
    if (!name) throw new SocialError('invalid-input', 'Blocklist name is required')
    const res = await callIpc('blocklists.read', { name })
    return {
      ok: true,
      blocklist: redactAny({
        name: res?.name || name,
        text: res?.text ?? res?.content ?? '',
        content: res?.text ?? res?.content ?? '',
      }),
    }
  }

  async function saveBlocklist({ name, content, text }) {
    const bodyText = typeof text === 'string' ? text : typeof content === 'string' ? content : null
    if (!name || bodyText === null) {
      throw new SocialError('invalid-input', 'Blocklist name and content string are required')
    }
    const res = await callIpc('blocklists.upsert', { name, text: bodyText })
    return { ok: true, blocklist: redactAny(res) }
  }

  async function bindBlocklist({ profileId, blocklists }) {
    if (!profileId || !Array.isArray(blocklists)) {
      throw new SocialError('invalid-input', 'profileId and blocklists array are required')
    }
    const existing = await findLocalProfile(profileId)
    if (!existing) throw new SocialError('not-found', `Profile "${profileId}" not found`)
    const payload = normalizeProfilePayload({ blocklists }, existing)
    const res = await callIpc('profiles.upsert', payload)
    return { ok: true, profile: redactProfile({ ...payload, ...res }) }
  }

  async function deleteBlocklist({ name }) {
    if (!name) throw new SocialError('invalid-input', 'Blocklist name is required')
    const res = await callIpc('blocklists.delete', { name })
    return { ok: true, deleted: name, result: redactAny(res) }
  }

  async function listExtensions({ profileId } = {}) {
    const current = sidecar.getStatus()
    if (!current.running) return { extensions: [], mirror: { active: false } }
    try {
      const [extRes, mirrorRes] = await Promise.all([
        ipcClient.call(profileId ? 'extensions.list' : 'extensions.list_all', profileId ? { profile_id: profileId } : {}),
        ipcClient.call('mirror.status', {}).catch((err) => {
          markOfflineIfError(err, current.generation)
          logger?.warn?.('omnimux-social: mirror.status failed', { error: err?.message })
          return { active: false }
        }),
      ])
      return { extensions: redactAny(asArray(extRes, 'extensions')), mirror: redactAny(mirrorRes) }
    } catch (err) {
      if (markOfflineIfError(err, current.generation)) return { extensions: [], mirror: { active: false } }
      throw err
    }
  }

  async function installExtension({ source, kind, profileId, profileIds }) {
    if (!source) throw new SocialError('invalid-input', 'Extension source (.crx path or 32-char Store ID) is required')
    let targetIds =
      Array.isArray(profileIds) && profileIds.length > 0
        ? profileIds.map(String)
        : profileId
          ? [String(profileId)]
          : []
    if (targetIds.length === 0) {
      const list = await callIpc('profiles.list', {})
      targetIds = asArray(list, 'profiles').map((p) => p?.id).filter(Boolean)
    }
    if (targetIds.length === 0) {
      throw new SocialError('invalid-input', 'Create at least one browser profile before installing an extension')
    }
    const trimmedSource = String(source).trim()
    const resolvedKind =
      kind || (/^[a-p]{32}$/.test(trimmedSource) ? 'store' : trimmedSource.toLowerCase().endsWith('.crx') ? 'crx' : 'unsupported')
    let res
    if (resolvedKind === 'store') {
      res = await callIpc('extensions.install_from_store', {
        ext_id: trimmedSource,
        profile_ids: targetIds,
      })
    } else if (resolvedKind === 'crx') {
      const crxPath = validateUserPath(trimmedSource, { label: 'extensionPath' })
      const installed = []
      for (const pid of targetIds) {
        const single = await callIpc('extensions.install', { profile_id: pid, path: crxPath })
        installed.push({ profileId: pid, extension: single })
      }
      res = installed.length === 1 ? installed[0].extension : { installed }
    } else {
      throw new SocialError(
        'invalid-input',
        'Upstream fury-agent v0.5.5 only accepts .crx extension packages or 32-character Chrome Web Store IDs',
      )
    }
    return { ok: true, extension: redactAny(res) }
  }

  async function removeExtension({ extensionId, profileId }) {
    if (!extensionId) throw new SocialError('invalid-input', 'extensionId is required')
    let targetIds = profileId ? [String(profileId)] : []
    if (targetIds.length === 0) {
      const allExts = await callIpc('extensions.list_all', {})
      const found = asArray(allExts, 'extensions').find((e) => e && e.id === extensionId)
      if (Array.isArray(found?.profiles)) {
        targetIds = found.profiles.map((p) => (typeof p === 'string' ? p : p?.id)).filter(Boolean)
      }
    }
    if (targetIds.length === 0) {
      throw new SocialError('invalid-input', 'profileId is required to remove an extension')
    }
    const results = []
    for (const pid of targetIds) {
      const r = await callIpc('extensions.remove', { id: extensionId, profile_id: pid })
      results.push({ profileId: pid, result: r })
    }
    return { ok: true, removed: extensionId, result: redactAny(results.length === 1 ? results[0].result : { removedFrom: results }) }
  }

  async function getMirrorStatus() {
    const current = sidecar.getStatus()
    if (!current.running) return { active: false }
    try {
      return redactAny(await ipcClient.call('mirror.status', {}))
    } catch (err) {
      if (markOfflineIfError(err, current.generation)) return { active: false }
      throw err
    }
  }

  async function startMirror({ profileIds, sourceProfileId, targetProfileIds, typing = true }) {
    const ids =
      Array.isArray(profileIds) && profileIds.length >= 2
        ? profileIds.map(String)
        : sourceProfileId && Array.isArray(targetProfileIds) && targetProfileIds.length > 0
          ? [String(sourceProfileId), ...targetProfileIds.map(String)]
          : []
    if (ids.length < 2) {
      throw new SocialError('invalid-input', 'At least two profile IDs are required for mirror_start')
    }
    const res = await callIpc('mirror.start', {
      profile_ids: ids,
      ...(typeof typing === 'boolean' ? { typing } : {}),
    })
    return { ok: true, mirror: redactAny(res) }
  }

  async function stopMirror() {
    return redactAny(await callIpc('mirror.stop', {}))
  }

  return {
    listProxies,
    upsertProxy,
    importProxies,
    deleteProxy,
    checkProxy,
    sniffProxy,
    listBlocklists,
    getBlocklist,
    saveBlocklist,
    bindBlocklist,
    deleteBlocklist,
    listExtensions,
    installExtension,
    removeExtension,
    getMirrorStatus,
    startMirror,
    stopMirror,
  }
}
