import { SocialError } from '../errors.js'
import { redactAny } from '../redact.js'
import { asArray } from './pibrowse-payloads.js'
import { assertSafeWarmupUrls } from './proxy-url-guard.js'

export const MAX_WARMUP_CONCURRENCY = 6
export const MAX_WARMUP_URLS = 20

function normalizeRange(raw, fallback, { min, max, label, strictLess = false }) {
  const input = Array.isArray(raw) && raw.length === 2 ? raw : fallback
  const lo = Number(input[0])
  const hi = Number(input[1])
  if (
    !Number.isInteger(lo) ||
    !Number.isInteger(hi) ||
    lo < min ||
    hi > max ||
    (strictLess ? lo >= hi : lo > hi)
  ) {
    throw new SocialError(
      'invalid-input',
      `${label} must be an integer pair within [${min}, ${max}] with lo ${strictLess ? '<' : '<='} hi`,
    )
  }
  return [lo, hi]
}

function normalizeUniqueIds(rawIds, { label, min = 1, max = MAX_WARMUP_CONCURRENCY }) {
  if (!Array.isArray(rawIds)) {
    throw new SocialError('invalid-input', `${label} must be an array`)
  }
  const unique = []
  const seen = new Set()
  for (const raw of rawIds) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    unique.push(id)
  }
  if (unique.length < min || unique.length > max) {
    throw new SocialError('invalid-input', `${label} must contain between ${min} and ${max} unique entries`)
  }
  return unique
}

/**
 * Create SSRF-guarded quick warmup (`warm.*`) and multi-day farm (`farm.*`)
 * IPC helpers for PiBrowseDriver.
 */
export function createPiBrowseWarmup({ ipcClient, sidecar, callIpc, markOfflineIfError, lookup }) {
  async function getWarmDefaults() {
    const current = sidecar.getStatus()
    if (!current.running) return { urls: [] }
    try {
      const res = await ipcClient.call('warm.defaults', {})
      return { urls: asArray(res, 'urls').map(String).filter(Boolean) }
    } catch (err) {
      if (markOfflineIfError(err, current.generation)) return { urls: [] }
      throw err
    }
  }

  async function resolveSafeUrls(rawUrls) {
    let candidates = rawUrls
    if (!Array.isArray(candidates) || candidates.length === 0) {
      const defaults = await getWarmDefaults()
      candidates = defaults.urls
    }
    return assertSafeWarmupUrls(candidates, { maxUrls: MAX_WARMUP_URLS, lookup })
  }

  async function startWarmup({
    profileIds,
    urls,
    dwellSeconds,
    followLink = true,
    closeAfter = true,
    names = {},
  } = {}) {
    const ids = normalizeUniqueIds(profileIds, { label: 'profileIds', min: 1, max: MAX_WARMUP_CONCURRENCY })
    const safeUrls = await resolveSafeUrls(urls)
    const dwell = normalizeRange(dwellSeconds, [8, 25], { min: 3, max: 120, label: 'dwellSeconds' })
    const res = await callIpc(
      'warm.start',
      {
        profile_ids: ids,
        plan: {
          urls: safeUrls,
          dwell_seconds: dwell,
          follow_link: Boolean(followLink),
          close_after: Boolean(closeAfter),
        },
        ...(names && typeof names === 'object' ? { names } : {}),
      },
      { timeoutMs: 25_000 },
    )
    return {
      ok: true,
      started: asArray(res, 'started').map(String),
      refused: asArray(res, 'refused').map(redactAny),
      urls: safeUrls,
      result: redactAny(res),
    }
  }

  async function getWarmStatus() {
    const current = sidecar.getStatus()
    if (!current.running) return { jobs: [] }
    try {
      const res = await ipcClient.call('warm.status', {})
      const jobs = Array.isArray(res) ? res : asArray(res, 'jobs')
      return { jobs: jobs.map(redactAny) }
    } catch (err) {
      if (markOfflineIfError(err, current.generation)) return { jobs: [] }
      throw err
    }
  }

  async function stopWarmup({ profileId } = {}) {
    const id = typeof profileId === 'string' ? profileId.trim() : ''
    if (!id) throw new SocialError('invalid-input', 'profileId is required')
    const res = await callIpc('warm.stop', { id })
    return { ok: true, profileId: id, stopping: Boolean(res?.stopping ?? true), result: redactAny(res) }
  }

  async function clearWarmup() {
    const res = await callIpc('warm.clear', {})
    return { ok: true, cleared: Boolean(res?.cleared ?? true), result: redactAny(res) }
  }

  async function listFarms() {
    const current = sidecar.getStatus()
    if (!current.running) return { nowMs: Date.now(), farms: [] }
    try {
      const res = await ipcClient.call('farm.list', {})
      return {
        nowMs: Number.isFinite(Number(res?.now_ms)) ? Number(res.now_ms) : Date.now(),
        farms: asArray(res, 'farms').map(redactAny),
      }
    } catch (err) {
      if (markOfflineIfError(err, current.generation)) return { nowMs: Date.now(), farms: [] }
      throw err
    }
  }

  async function createFarm({
    name,
    urls,
    days = 7,
    sitesPerDay = [3, 6],
    hours = [10, 22],
    dwellSeconds = [8, 25],
    followLink = true,
    atOnce = 2,
    setStage = false,
    targets = [],
  } = {}) {
    if (!Array.isArray(targets) || targets.length < 1 || targets.length > 50) {
      throw new SocialError('invalid-input', 'targets must contain between 1 and 50 profiles')
    }
    const cleanTargets = targets.map((t) => {
      const id = typeof t?.id === 'string' ? t.id.trim() : ''
      if (!id) throw new SocialError('invalid-input', 'Each farm target requires a profile id')
      return {
        id,
        name: String(t.name || id).trim() || id,
        origin: 'local',
        ...(typeof t.timezone === 'string' && t.timezone.trim() ? { timezone: t.timezone.trim() } : {}),
      }
    })
    const safeUrls = await resolveSafeUrls(urls)
    const daysNum = Number(days)
    if (!Number.isInteger(daysNum) || daysNum < 1 || daysNum > 90) {
      throw new SocialError('invalid-input', 'days must be an integer between 1 and 90')
    }
    const sitesRange = normalizeRange(sitesPerDay, [3, 6], { min: 1, max: 50, label: 'sitesPerDay' })
    const hoursRange = normalizeRange(hours, [10, 22], { min: 0, max: 24, label: 'hours', strictLess: true })
    const dwellRange = normalizeRange(dwellSeconds, [8, 25], { min: 3, max: 120, label: 'dwellSeconds' })
    const atOnceNum = Number(atOnce)
    if (!Number.isInteger(atOnceNum) || atOnceNum < 1 || atOnceNum > MAX_WARMUP_CONCURRENCY) {
      throw new SocialError('invalid-input', `atOnce must be an integer between 1 and ${MAX_WARMUP_CONCURRENCY}`)
    }
    const res = await callIpc(
      'farm.create',
      {
        spec: {
          ...(typeof name === 'string' && name.trim() ? { name: name.trim() } : {}),
          urls: safeUrls,
          days: daysNum,
          sites_per_day: sitesRange,
          hours: hoursRange,
          dwell_seconds: dwellRange,
          follow_link: Boolean(followLink),
          at_once: atOnceNum,
          set_stage: Boolean(setStage),
        },
        targets: cleanTargets,
      },
      { timeoutMs: 25_000 },
    )
    return { ok: true, id: res?.id || null, urls: safeUrls, result: redactAny(res) }
  }

  async function pauseFarm({ farmId, paused = true } = {}) {
    const id = typeof farmId === 'string' ? farmId.trim() : ''
    if (!id) throw new SocialError('invalid-input', 'farmId is required')
    const res = await callIpc('farm.pause', { id, paused: Boolean(paused) })
    return { ok: true, farmId: id, paused: Boolean(paused), result: redactAny(res) }
  }

  async function deleteFarm({ farmId } = {}) {
    const id = typeof farmId === 'string' ? farmId.trim() : ''
    if (!id) throw new SocialError('invalid-input', 'farmId is required')
    const res = await callIpc('farm.delete', { id })
    return { ok: true, deleted: id, result: redactAny(res) }
  }

  return {
    getWarmDefaults,
    startWarmup,
    getWarmStatus,
    stopWarmup,
    clearWarmup,
    listFarms,
    createFarm,
    pauseFarm,
    deleteFarm,
  }
}
