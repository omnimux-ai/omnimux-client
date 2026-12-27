const MACOS_OS_RE = /(?:^|[^a-z])(?:macos|mac|darwin|osx|os\s*x)(?=\d|[^a-z]|$)/i
const WINDOWS_OS_RE = /(?:^|[^a-z])win(?:dows)?(?=\d|[^a-z]|$)/i
const ANDROID_OS_RE = /(?:^|[^a-z])android(?=\d|[^a-z]|$)/i
const IOS_OS_RE = /(?:^|[^a-z])(?:ios|iphone|ipad)(?=\d|[^a-z]|$)/i
const LINUX_OS_RE = /(?:^|[^a-z])(?:linux|ubuntu|debian|fedora)(?=\d|[^a-z]|$)/i

const HOST_OS_MATCHERS = Object.freeze({
  darwin: MACOS_OS_RE,
  win32: WINDOWS_OS_RE,
  linux: LINUX_OS_RE,
})

/**
 * Normalize a persona's OS family from `os` and `id`, matching compact forms
 * like `win11` or `mac14` while rejecting false substring hits like `twin-linux` or `macaroni`.
 */
export function normalizePersonaOsFamily(rawOs, rawId = '') {
  const text = `${String(rawOs || '')} ${String(rawId || '')}`.toLowerCase()
  if (MACOS_OS_RE.test(text)) return 'macos'
  if (WINDOWS_OS_RE.test(text)) return 'windows'
  if (ANDROID_OS_RE.test(text)) return 'android'
  if (IOS_OS_RE.test(text)) return 'ios'
  if (LINUX_OS_RE.test(text)) return 'linux'
  return 'unknown'
}

export function resolveHostOsFamily(platform = process.platform) {
  if (platform === 'darwin') return 'macos'
  if (platform === 'win32') return 'windows'
  if (platform === 'linux') return 'linux'
  return 'unknown'
}

/**
 * Check whether a persona entry matches the host operating system family.
 * @param {object | null | undefined} persona
 * @param {string} [platform]
 * @returns {boolean}
 */
export function matchesHostOs(persona, platform = process.platform) {
  if (!persona || typeof persona !== 'object') return false
  const matcher = HOST_OS_MATCHERS[platform]
  if (!matcher) return true
  const raw = String(persona.os || persona.id || '')
  return matcher.test(raw)
}

function formatScreenKey(screen) {
  if (Array.isArray(screen) && screen.length >= 2) {
    return `${screen[0]}x${screen[1]}`
  }
  if (screen && typeof screen === 'object' && Number.isFinite(screen.width) && Number.isFinite(screen.height)) {
    return `${screen.width}x${screen.height}`
  }
  return String(screen || '').trim()
}

function buildHardwareTupleKey(persona) {
  const gpu = String(persona?.gpu || persona?.webgl_renderer || '').trim().toLowerCase()
  const screen = formatScreenKey(persona?.screen).toLowerCase()
  return `${gpu}|${screen}`
}

function extractProfilePersonaId(profile) {
  const id = profile?.persona_id ?? profile?.persona ?? ''
  return typeof id === 'string' ? id.trim() : ''
}

function positiveWeight(persona) {
  const w = Number(persona?.weight)
  return Number.isFinite(w) && w > 0 ? w : null
}

/**
 * Pick a market-weighted persona preferring the host OS family, least-used
 * `persona_id` tier, and least-used `(gpu|screen)` hardware tuple.
 */
export function pickDiversePersona({ personas = [], profiles = [], platform = process.platform, rng = Math.random } = {}) {
  const validPersonas = (Array.isArray(personas) ? personas : []).filter(
    (p) => p && typeof p.id === 'string' && p.id.trim(),
  )
  if (validPersonas.length === 0) {
    return {
      personaId: '',
      persona: null,
      hostOsMismatch: false,
      usedCount: 0,
      poolExhausted: false,
      candidateCount: 0,
    }
  }

  const hostCandidates = validPersonas.filter((p) => matchesHostOs(p, platform))
  const hostOsMismatch = hostCandidates.length === 0
  const pool = hostOsMismatch ? validPersonas : hostCandidates

  const personaById = new Map(validPersonas.map((p) => [p.id.trim(), p]))
  const personaCounts = new Map()
  const tupleCounts = new Map()
  for (const prof of Array.isArray(profiles) ? profiles : []) {
    const pid = extractProfilePersonaId(prof)
    if (!pid) continue
    personaCounts.set(pid, (personaCounts.get(pid) || 0) + 1)
    const meta = personaById.get(pid)
    if (meta) {
      const tk = buildHardwareTupleKey(meta)
      if (tk !== '|') {
        tupleCounts.set(tk, (tupleCounts.get(tk) || 0) + 1)
      }
    }
  }

  // Primary tier: least-used persona_id
  let minPersonaUse = Number.POSITIVE_INFINITY
  for (const p of pool) {
    const count = personaCounts.get(p.id.trim()) || 0
    if (count < minPersonaUse) minPersonaUse = count
  }
  const leastUsedById = pool.filter((p) => (personaCounts.get(p.id.trim()) || 0) === minPersonaUse)

  // Secondary tie-break: least-used (gpu|screen) hardware tuple
  let minTupleUse = Number.POSITIVE_INFINITY
  for (const p of leastUsedById) {
    const tk = buildHardwareTupleKey(p)
    const count = tk === '|' ? 0 : (tupleCounts.get(tk) || 0)
    if (count < minTupleUse) minTupleUse = count
  }
  const tier = leastUsedById.filter((p) => {
    const tk = buildHardwareTupleKey(p)
    const count = tk === '|' ? 0 : (tupleCounts.get(tk) || 0)
    return count === minTupleUse
  })

  const weights = tier.map((p) => positiveWeight(p))
  const hasExplicitWeights = weights.some((w) => w !== null)
  const effectiveWeights = hasExplicitWeights
    ? weights.map((w) => (w !== null ? w : 1 / tier.length))
    : tier.map(() => 1)
  const totalWeight = effectiveWeights.reduce((acc, w) => acc + w, 0)
  const roll = Math.max(0, Math.min(0.9999999, Number(rng()) || 0)) * totalWeight
  let acc = 0
  let chosen = tier[tier.length - 1]
  for (let i = 0; i < tier.length; i += 1) {
    acc += effectiveWeights[i]
    if (roll < acc) {
      chosen = tier[i]
      break
    }
  }

  return {
    personaId: chosen.id.trim(),
    persona: chosen,
    hostOsMismatch,
    usedCount: minPersonaUse,
    poolExhausted: minPersonaUse > 0,
    candidateCount: pool.length,
    hostOsFamily: resolveHostOsFamily(platform),
    personaOsFamily: normalizePersonaOsFamily(chosen.os, chosen.id),
  }
}

/**
 * Analyze matrix-wide persona reuse and concentration risk.
 */
export function analyzePersonaDiversity({ profiles = [], personas = [], accounts = [], platform = process.platform } = {}) {
  const validPersonas = (Array.isArray(personas) ? personas : []).filter(
    (p) => p && typeof p.id === 'string' && p.id.trim(),
  )
  const hostOsPersonaCount = validPersonas.filter((p) => matchesHostOs(p, platform)).length

  const activeProfileIds = new Set(
    (Array.isArray(accounts) ? accounts : [])
      .filter((a) => a && a.status !== 'archived' && (a.runtimeKind || 'browser') === 'browser' && a.profileId)
      .map((a) => String(a.profileId).trim()),
  )
  const allProfiles = (Array.isArray(profiles) ? profiles : []).filter(Boolean)
  const targetProfiles = activeProfileIds.size > 0
    ? allProfiles.filter((p) => activeProfileIds.has(String(p.id || '').trim()))
    : allProfiles

  const counts = new Map()
  for (const prof of targetProfiles) {
    const pid = extractProfilePersonaId(prof)
    if (!pid) continue
    counts.set(pid, (counts.get(pid) || 0) + 1)
  }

  const distribution = Array.from(counts.entries())
    .map(([personaId, count]) => ({ personaId, count }))
    .sort((a, b) => b.count - a.count || a.personaId.localeCompare(b.personaId))

  const totalProfiles = targetProfiles.length
  const uniquePersonasUsed = counts.size
  const top = distribution[0] || null
  const topPersonaId = top?.personaId || null
  const topPersonaCount = top?.count || 0
  const topPersonaShare = totalProfiles > 0 ? Math.round((topPersonaCount / totalProfiles) * 1000) / 1000 : 0
  let collisionPairs = 0
  for (const entry of distribution) {
    collisionPairs += (entry.count * (entry.count - 1)) / 2
  }
  const concentrationWarning =
    totalProfiles >= 3 && (uniquePersonasUsed <= 1 || topPersonaShare >= 0.75)

  return {
    totalProfiles,
    uniquePersonasUsed,
    hostOsPersonaCount,
    topPersonaId,
    topPersonaCount,
    topPersonaShare,
    collisionPairs,
    concentrationWarning,
    distribution,
  }
}
