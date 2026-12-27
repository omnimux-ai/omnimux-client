import { SocialError } from '../errors.js'
import { resolveHostOsFamily } from './persona-picker.js'

export const ALLOWED_OVERRIDE_KEYS = Object.freeze([
  'ui_locale',
  'screen',
  'cores',
  'memory_gb',
  'gpu',
  'geolocation',
  'canvas',
  'netinfo',
  'fonts_hidden',
])

const ALLOWED_KEY_SET = new Set(ALLOWED_OVERRIDE_KEYS)
const ALLOWED_MEMORY_GB = new Set([2, 4, 8, 16, 32])
const ALLOWED_NETINFO_KEYS = new Set(['effectiveType', 'downlink', 'rtt', 'saveData'])
const ALLOWED_EFFECTIVE_TYPES = new Set(['slow-2g', '2g', '3g', '4g'])
const BCP47_RE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/
const MACOS_DPRS = Object.freeze([1, 2])
const WINDOWS_DPRS = Object.freeze([1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 3])
const DEFAULT_DPRS = Object.freeze([1, 2])

function personaOsFamily(persona) {
  const raw = `${String(persona?.os || '')} ${String(persona?.id || '')}`.toLowerCase()
  if (/\b(?:mac|macos|darwin)\b|os\s*x/.test(raw)) return 'macos'
  if (/\bwin(?:dows|32|64)?\b/.test(raw)) return 'windows'
  if (/\bandroid\b/.test(raw)) return 'android'
  if (/\b(?:ios|iphone|ipad)\b/.test(raw)) return 'ios'
  if (/\b(?:linux|ubuntu|debian|fedora)\b/.test(raw)) return 'linux'
  return 'unknown'
}

function parseStrictFiniteNumber(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : Number.NaN
  if (typeof val === 'string' && val.trim() !== '') {
    const num = Number(val.trim())
    return Number.isFinite(num) ? num : Number.NaN
  }
  return Number.NaN
}

function allowedDprsForOs(osFamily) {
  if (osFamily === 'macos') return MACOS_DPRS
  if (osFamily === 'windows') return WINDOWS_DPRS
  return DEFAULT_DPRS
}

function isPlainObject(val) {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val))
}

function assertStepMultiple(val, step) {
  const ratio = val / step
  return Math.abs(ratio - Math.round(ratio)) < 1e-6
}

/**
 * Evaluate non-fatal anti-detect trap warnings for a persona + overrides combination.
 */
export function evaluateProfileTrapWarnings({
  persona = null,
  overrides = {},
  hostPlatform = process.platform,
} = {}) {
  const warnings = []
  const hostOs = resolveHostOsFamily(hostPlatform)
  const targetOs = persona ? personaOsFamily(persona) : 'unknown'
  const safeOverrides = isPlainObject(overrides) ? overrides : {}

  if (hostOs !== 'unknown' && targetOs !== 'unknown' && targetOs !== hostOs) {
    warnings.push({
      id: 'cross_os_persona',
      level: 'high',
      message: `Persona OS (${targetOs}) does not match host OS (${hostOs}); cross-OS profiles trigger high tampering scores.`,
    })
  }
  if (typeof safeOverrides.memory_gb === 'number' && safeOverrides.memory_gb > 8) {
    warnings.push({
      id: 'high_device_memory',
      level: 'warn',
      message: `Overriding deviceMemory to ${safeOverrides.memory_gb} GB increases anti-detect flagging; 8 GB or less is recommended.`,
    })
  }
  if (safeOverrides.screen && targetOs !== 'android' && targetOs !== 'ios') {
    warnings.push({
      id: 'spoofed_desktop_screen',
      level: 'warn',
      message: 'Spoofing a desktop screen resolution can raise anomaly scores compared to leaving screen on the real monitor.',
    })
  }
  if (safeOverrides.canvas === 'noise') {
    warnings.push({
      id: 'canvas_noise_masking',
      level: 'info',
      message: 'Canvas noise isolates multi-account hashes on the same host, though some detectors flag masking.',
    })
  }
  return warnings
}

/**
 * Validate PiBrowse `MachineOverrides` strictly against the 9-field allowlist.
 * Returns sanitized `overrides` plus `warnings`.
 */
export function validateProfileOverrides(
  rawOverrides,
  { basePersona = null, personas = [], hostPlatform = process.platform } = {},
) {
  if (rawOverrides === undefined || rawOverrides === null) {
    return {
      overrides: {},
      warnings: evaluateProfileTrapWarnings({ persona: basePersona, overrides: {}, hostPlatform }),
    }
  }
  if (!isPlainObject(rawOverrides)) {
    throw new SocialError('invalid-input', 'Profile overrides must be a plain object')
  }
  for (const key of Object.keys(rawOverrides)) {
    if (!ALLOWED_KEY_SET.has(key)) {
      throw new SocialError('invalid-input', `Unknown profile override field "${key}"`)
    }
  }

  const baseOs = basePersona ? personaOsFamily(basePersona) : 'unknown'
  const out = {}

  if (rawOverrides.ui_locale !== undefined && rawOverrides.ui_locale !== null && rawOverrides.ui_locale !== '') {
    if (typeof rawOverrides.ui_locale !== 'string' || !BCP47_RE.test(rawOverrides.ui_locale.trim())) {
      throw new SocialError('invalid-input', 'overrides.ui_locale must be a valid BCP-47 locale string')
    }
    out.ui_locale = rawOverrides.ui_locale.trim()
  }

  if (rawOverrides.screen !== undefined && rawOverrides.screen !== null) {
    if (baseOs === 'android') {
      throw new SocialError('invalid-input', 'overrides.screen is not supported on Android personas')
    }
    if (!isPlainObject(rawOverrides.screen)) {
      throw new SocialError('invalid-input', 'overrides.screen must be an object with width, height, and device_pixel_ratio')
    }
    const width = Number(rawOverrides.screen.width)
    const height = Number(rawOverrides.screen.height)
    const dpr = Number(rawOverrides.screen.device_pixel_ratio)
    if (!Number.isInteger(width) || width < 640 || width > 7680) {
      throw new SocialError('invalid-input', 'overrides.screen.width must be an integer between 640 and 7680')
    }
    if (!Number.isInteger(height) || height < 480 || height > 4320) {
      throw new SocialError('invalid-input', 'overrides.screen.height must be an integer between 480 and 4320')
    }
    const allowedDprs = allowedDprsForOs(baseOs)
    if (!Number.isFinite(dpr) || !allowedDprs.some((candidate) => Math.abs(candidate - dpr) < 1e-6)) {
      throw new SocialError('invalid-input', `overrides.screen.device_pixel_ratio must be one of ${allowedDprs.join(', ')}`)
    }
    if (
      Math.abs(width * dpr - Math.round(width * dpr)) >= 1e-6 ||
      Math.abs(height * dpr - Math.round(height * dpr)) >= 1e-6
    ) {
      throw new SocialError('invalid-input', 'overrides.screen logical dimensions multiplied by DPR must be integer physical pixels')
    }
    out.screen = { width, height, device_pixel_ratio: dpr }
  }

  if (rawOverrides.memory_gb !== undefined && rawOverrides.memory_gb !== null) {
    const mem = Number(rawOverrides.memory_gb)
    if (!Number.isInteger(mem) || !ALLOWED_MEMORY_GB.has(mem)) {
      throw new SocialError('invalid-input', 'overrides.memory_gb must be one of 2, 4, 8, 16, 32')
    }
    if (baseOs === 'android' && mem > 8) {
      throw new SocialError('invalid-input', 'overrides.memory_gb cannot exceed 8 GB on Android personas')
    }
    out.memory_gb = mem
  }

  if (rawOverrides.cores !== undefined && rawOverrides.cores !== null) {
    const cores = Number(rawOverrides.cores)
    if (!Number.isInteger(cores) || cores < 2 || cores > 128 || cores % 2 !== 0) {
      throw new SocialError('invalid-input', 'overrides.cores must be an even integer between 2 and 128')
    }
    if (out.memory_gb !== undefined && out.memory_gb < 4 && cores > 8) {
      throw new SocialError('invalid-input', 'overrides.cores cannot exceed 8 when memory_gb is under 4 GB')
    }
    out.cores = cores
  }

  if (rawOverrides.gpu !== undefined && rawOverrides.gpu !== null && rawOverrides.gpu !== '') {
    if (typeof rawOverrides.gpu !== 'string' || !rawOverrides.gpu.trim()) {
      throw new SocialError('invalid-input', 'overrides.gpu must be a non-empty donor persona ID string')
    }
    const donorId = rawOverrides.gpu.trim()
    const hasCatalog = Array.isArray(personas) && personas.length > 0
    const donor = hasCatalog ? personas.find((p) => p && p.id === donorId) : null
    if (hasCatalog && !donor) {
      throw new SocialError('invalid-input', `Unknown GPU donor persona ID "${donorId}"`)
    }
    if (baseOs !== 'unknown') {
      const donorOs = donor ? personaOsFamily(donor) : personaOsFamily({ id: donorId })
      if (donorOs !== 'unknown' && donorOs !== baseOs) {
        throw new SocialError(
          'invalid-input',
          `Cross-OS GPU override is blocked (${donorOs} donor on ${baseOs} persona)`,
        )
      }
    }
    out.gpu = donorId
  }

  if (rawOverrides.geolocation !== undefined && rawOverrides.geolocation !== null) {
    if (!isPlainObject(rawOverrides.geolocation)) {
      throw new SocialError('invalid-input', 'overrides.geolocation must be an object with latitude and longitude')
    }
    const lat = parseStrictFiniteNumber(rawOverrides.geolocation.latitude)
    const lon = parseStrictFiniteNumber(rawOverrides.geolocation.longitude)
    if (!Number.isFinite(lat) || lat < -90 || lat > 90) {
      throw new SocialError('invalid-input', 'overrides.geolocation.latitude must be between -90 and 90')
    }
    if (!Number.isFinite(lon) || lon < -180 || lon > 180) {
      throw new SocialError('invalid-input', 'overrides.geolocation.longitude must be between -180 and 180')
    }
    out.geolocation = { latitude: lat, longitude: lon }
  }

  if (rawOverrides.canvas !== undefined && rawOverrides.canvas !== null && rawOverrides.canvas !== '') {
    if (rawOverrides.canvas !== 'noise' && rawOverrides.canvas !== 'real') {
      throw new SocialError('invalid-input', 'overrides.canvas must be "noise" or "real"')
    }
    out.canvas = rawOverrides.canvas
  }

  if (rawOverrides.netinfo !== undefined && rawOverrides.netinfo !== null) {
    if (!isPlainObject(rawOverrides.netinfo)) {
      throw new SocialError('invalid-input', 'overrides.netinfo must be a plain object')
    }
    for (const nk of Object.keys(rawOverrides.netinfo)) {
      if (!ALLOWED_NETINFO_KEYS.has(nk)) {
        throw new SocialError('invalid-input', `Unknown overrides.netinfo field "${nk}"`)
      }
    }
    const netinfo = {}
    if (rawOverrides.netinfo.effectiveType !== undefined) {
      if (!ALLOWED_EFFECTIVE_TYPES.has(rawOverrides.netinfo.effectiveType)) {
        throw new SocialError('invalid-input', 'overrides.netinfo.effectiveType must be slow-2g, 2g, 3g, or 4g')
      }
      netinfo.effectiveType = rawOverrides.netinfo.effectiveType
    }
    if (rawOverrides.netinfo.downlink !== undefined) {
      const dl = parseStrictFiniteNumber(rawOverrides.netinfo.downlink)
      if (!Number.isFinite(dl) || dl < 0 || dl > 10 || !assertStepMultiple(dl, 0.05)) {
        throw new SocialError('invalid-input', 'overrides.netinfo.downlink must be 0..10 in steps of 0.05')
      }
      netinfo.downlink = Number(dl.toFixed(2))
    }
    if (rawOverrides.netinfo.rtt !== undefined) {
      const rtt = parseStrictFiniteNumber(rawOverrides.netinfo.rtt)
      if (!Number.isInteger(rtt) || rtt < 0 || rtt > 3000 || rtt % 50 !== 0) {
        throw new SocialError('invalid-input', 'overrides.netinfo.rtt must be an integer 0..3000 in steps of 50')
      }
      netinfo.rtt = rtt
    }
    if (rawOverrides.netinfo.saveData !== undefined) {
      if (typeof rawOverrides.netinfo.saveData !== 'boolean') {
        throw new SocialError('invalid-input', 'overrides.netinfo.saveData must be a boolean')
      }
      netinfo.saveData = rawOverrides.netinfo.saveData
    }
    out.netinfo = netinfo
  }

  if (rawOverrides.fonts_hidden !== undefined && rawOverrides.fonts_hidden !== null) {
    if (!Array.isArray(rawOverrides.fonts_hidden) || rawOverrides.fonts_hidden.length > 100) {
      throw new SocialError('invalid-input', 'overrides.fonts_hidden must be an array of up to 100 font names')
    }
    const fonts = []
    for (const entry of rawOverrides.fonts_hidden) {
      if (typeof entry !== 'string' || !entry.trim()) {
        throw new SocialError('invalid-input', 'overrides.fonts_hidden entries must be non-empty strings')
      }
      fonts.push(entry.trim())
    }
    out.fonts_hidden = fonts
  }

  return {
    overrides: out,
    warnings: evaluateProfileTrapWarnings({ persona: basePersona, overrides: out, hostPlatform }),
  }
}
