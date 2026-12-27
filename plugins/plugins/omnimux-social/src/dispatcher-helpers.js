import {
  assertAccountAgentUsable,
  assertDevicesAgentUsable,
  assertProfilesAgentUsable,
  findBlockingAccountForProfile,
} from './accounts/permission.js'
import { classifyIpPurity } from './engine/ip-purity.js'
import { SocialError } from './errors.js'

export function resolveAccountProxyId(acc, profiles = []) {
  if (acc?.proxyId) return acc.proxyId
  const profile = acc?.profileId ? profiles.find((p) => p && p.id === acc.profileId) || null : null
  return profile?.proxy_id || profile?.proxy?.id || null
}

export function extractNetworkProbeInfo(raw) {
  const result = raw?.result && typeof raw.result === 'object' ? raw.result : raw && typeof raw === 'object' ? raw : {}
  const ok = result.ok !== false && !result.error
  const rawLatency = result.latency_ms ?? result.latencyMs
  const latencyMs = typeof rawLatency === 'number' && Number.isFinite(rawLatency) ? Math.round(rawLatency) : null
  const exitOrg = result.org || result.isp || result.asn || null
  const exitTimezone = result.timezone || result.tz || null
  const ipPurity = ok
    ? classifyIpPurity({
        org: result.org || null,
        isp: result.isp || null,
        asn: result.asn || null,
        suggestedKind: result.suggested_kind || result.suggestedKind || null,
        notes: result.notes || result.diagnose_notes || null,
      })
    : null
  return {
    ok,
    exitIp: result.ip || result.exit_ip || null,
    exitCountry: result.country || result.country_code || null,
    exitOrg,
    exitTimezone,
    ipPurity,
    latencyMs,
    error: ok ? null : String(result.error || result.message || 'Network check failed'),
  }
}

export async function mapWithConcurrency(items, concurrency, worker) {
  const out = new Array(items.length)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const idx = nextIdx++
      out[idx] = await worker(items[idx], idx)
    }
  })
  await Promise.all(runners)
  return out
}

export function isProfileNotFoundError(err) {
  return Boolean(
    err &&
      ((err instanceof SocialError && err.code === 'not-found') ||
        /not found|does not exist/i.test(err instanceof Error ? err.message : String(err || ''))),
  )
}

export function normalizeExplicitProfileIds(rawList) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(rawList) ? rawList : [rawList]) {
    if (raw === null || raw === undefined) continue
    const pid = String(raw).trim()
    if (!pid || seen.has(pid)) continue
    seen.add(pid)
    out.push(pid)
  }
  return out
}

/**
 * Create shared dispatcher context helpers for sidecar status, interactive launch,
 * caller-scoped profile permission checks, and driver profile/proxy loading.
 */
export function createDispatcherContext({ driver, devicesStore = null, accountsStore, sessionPool, logger }) {
  async function isDriverSidecarRunning() {
    if (typeof driver.isSidecarRunning === 'function') {
      return Boolean(driver.isSidecarRunning())
    }
    const status = typeof driver.getRuntimeStatus === 'function'
      ? await driver.getRuntimeStatus().catch(() => null)
      : null
    return Boolean(status?.sidecar?.running)
  }

  async function launchInteractiveWindow({ profileId, url, cdp = true }) {
    const useCdp = cdp !== false
    await sessionPool?.detachUserInteractive?.(profileId)
    const res = url && typeof driver.openUrl === 'function'
      ? await driver.openUrl({
          profileId,
          url,
          background: false,
          cdp: useCdp,
          reuseIfRunning: true,
          waitUntilLoad: false,
        })
      : await driver.launchProfile({
          id: profileId,
          ...(url ? { url } : {}),
          cdp: useCdp,
        })
    if (res?.reused && typeof driver.focusProfile === 'function') {
      await driver.focusProfile({ id: profileId }).catch((err) => {
        logger?.warn?.('omnimux-social: launchInteractiveWindow focusProfile warning', {
          profileId,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    return res
  }

  async function assertProfileIdsUsableForCaller(profileIds, caller) {
    if (caller !== 'agent') return
    const cleaned = normalizeExplicitProfileIds(profileIds)
    if (cleaned.length === 0) return
    const allAccounts = await accountsStore.list()
    assertProfilesAgentUsable(allAccounts, cleaned, caller)
  }

  async function assertNoDisabledProfilesForWildcard(caller) {
    if (caller !== 'agent') return
    const allAccounts = await accountsStore.list()
    for (const acc of Array.isArray(allAccounts) ? allAccounts : []) {
      if (!acc?.profileId) continue
      const blocker = findBlockingAccountForProfile(allAccounts, acc.profileId)
      if (blocker) assertAccountAgentUsable(blocker, caller)
    }
  }

  async function assertDeviceIdsUsableForCaller(deviceIds, caller) {
    if (caller !== 'agent') return
    const cleaned = normalizeExplicitProfileIds(deviceIds)
    if (cleaned.length === 0) return
    const allAccounts = await accountsStore.list()
    assertDevicesAgentUsable(allAccounts, cleaned, caller)
  }

  async function safeLoadDriverContext() {
    const [{ profiles }, { proxies }] = await Promise.all([
      driver.listProfiles().catch((err) => {
        logger?.warn?.('omnimux-social: listProfiles fallback in consistency/overview', { error: err?.message })
        return { profiles: [], trash: [], groups: [] }
      }),
      driver.listProxies().catch((err) => {
        logger?.warn?.('omnimux-social: listProxies fallback in consistency/overview', { error: err?.message })
        return { proxies: [] }
      }),
    ])
    return { profiles, proxies }
  }

  async function safeLoadDevices() {
    if (!devicesStore) return []
    return devicesStore.list().catch((err) => {
      logger?.warn?.('omnimux-social: devicesStore.list fallback in consistency/overview', { error: err?.message })
      return []
    })
  }

  return {
    isDriverSidecarRunning,
    launchInteractiveWindow,
    assertProfileIdsUsableForCaller,
    assertNoDisabledProfilesForWildcard,
    assertDeviceIdsUsableForCaller,
    safeLoadDriverContext,
    safeLoadDevices,
  }
}
