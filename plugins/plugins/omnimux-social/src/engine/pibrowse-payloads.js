import { SocialError } from '../errors.js'
import { validateProfileOverrides } from './profile-overrides-guard.js'
import { assertSafeProxyActionUrlSyntax } from './proxy-url-guard.js'

export function cleanOptionalId(val) {
  if (typeof val !== 'string') return null
  const trimmed = val.trim()
  return !trimmed || trimmed === 'all' ? null : trimmed
}

export function asArray(val, field) {
  if (Array.isArray(val)) return val
  if (val && typeof val === 'object' && Array.isArray(val[field])) return val[field]
  return []
}

export function pickDefaultPersonaId(personas, platform = process.platform) {
  const list = asArray(personas, 'personas').filter((p) => p && typeof p.id === 'string' && p.id.trim())
  if (list.length === 0) return ''
  const want = platform === 'darwin' ? /mac/i : platform === 'win32' ? /win/i : /linux/i
  const match = list.find((p) => want.test(String(p.os || p.id)))
  return (match || list[0]).id
}

export function resolveDefaultHostTimezone() {
  if (typeof Intl?.DateTimeFormat === 'function') {
    const tz = Intl.DateTimeFormat().resolvedOptions()?.timeZone
    if (typeof tz === 'string' && tz.trim()) return tz.trim()
  }
  return 'UTC'
}

export function resolveDefaultHostLanguages() {
  if (typeof Intl?.DateTimeFormat === 'function') {
    const locale = Intl.DateTimeFormat().resolvedOptions()?.locale
    if (typeof locale === 'string' && locale.trim()) {
      const normalized = locale.trim().replace('_', '-')
      const lang = normalized.split('-')[0]
      return lang && lang.toLowerCase() !== normalized.toLowerCase()
        ? [normalized, lang]
        : [normalized]
    }
  }
  return ['en-US', 'en']
}

export function normalizeProfilePayload(body = {}, existing = null, opts = {}) {
  const id = existing?.id ?? (typeof body.id === 'string' ? body.id.trim() : '')
  const name = typeof body.name === 'string' ? body.name.trim() : String(existing?.name || '').trim()
  if (!opts.allowEmptyName && !name) {
    throw new SocialError('invalid-input', 'Profile name is required')
  }

  let projectId = existing?.project_id ?? null
  for (const key of ['project_id', 'projectId', 'group_id', 'groupId']) {
    if (body[key] !== undefined) {
      projectId = cleanOptionalId(body[key])
      break
    }
  }

  let proxyId = existing?.proxy_id ?? existing?.proxy?.id ?? null
  for (const key of ['proxy_id', 'proxyId']) {
    if (body[key] !== undefined) {
      proxyId = cleanOptionalId(body[key])
      break
    }
  }

  const alignToProxy = body.alignToProxy === true || body.align_to_proxy === true
  const defaultTimezone = !existing && !proxyId ? resolveDefaultHostTimezone() : null
  const defaultLanguages = !existing && !proxyId ? resolveDefaultHostLanguages() : null

  const explicitPersona = cleanOptionalId(body.persona_id) ?? cleanOptionalId(body.persona)
  const personaId =
    explicitPersona ?? cleanOptionalId(existing?.persona_id) ?? cleanOptionalId(opts.fallbackPersonaId) ?? ''
  if (!opts.allowEmptyPersona && !personaId) {
    throw new SocialError('invalid-input', 'A valid Persona ID is required (call personas.list first)')
  }

  let startUrls = Array.isArray(existing?.start_urls) ? existing.start_urls.map(String).filter(Boolean) : []
  if (Array.isArray(body.start_urls)) {
    startUrls = body.start_urls.map((u) => String(u).trim()).filter(Boolean)
  } else if (typeof body.start_url === 'string' || typeof body.startUrl === 'string') {
    const raw = String(body.start_url ?? body.startUrl ?? '').trim()
    startUrls = raw ? [raw] : []
  }

  const allowNoProxy =
    typeof body.allow_no_proxy === 'boolean'
      ? body.allow_no_proxy
      : typeof body.allowNoProxy === 'boolean'
        ? body.allowNoProxy
        : existing
          ? Boolean(existing.allow_no_proxy)
          : !proxyId

  const fpSeed =
    typeof body.fp_seed === 'number' && Number.isFinite(body.fp_seed)
      ? Math.trunc(body.fp_seed)
      : typeof existing?.fp_seed === 'number' && Number.isFinite(existing.fp_seed)
        ? Math.trunc(existing.fp_seed)
        : 0

  return {
    id,
    project_id: projectId,
    name,
    notes: typeof body.notes === 'string' ? body.notes : String(existing?.notes ?? ''),
    tags: Array.isArray(body.tags)
      ? body.tags.map(String)
      : Array.isArray(existing?.tags)
        ? existing.tags.map(String)
        : [],
    status: typeof body.status === 'string' ? body.status : String(existing?.status ?? ''),
    blocklists: Array.isArray(body.blocklists)
      ? body.blocklists.map(String)
      : Array.isArray(existing?.blocklists)
        ? existing.blocklists.map(String)
        : [],
    inline_lists: Array.isArray(body.inline_lists)
      ? body.inline_lists
      : Array.isArray(existing?.inline_lists)
        ? existing.inline_lists
        : [],
    persona_id: personaId,
    fp_seed: fpSeed,
    allow_no_proxy: allowNoProxy,
    proxy: null,
    proxy_id: proxyId,
    timezone: alignToProxy
      ? null
      : body.timezone !== undefined
        ? (body.timezone ? String(body.timezone) : null)
        : (existing ? (existing.timezone ?? null) : defaultTimezone),
    languages: alignToProxy
      ? null
      : body.languages !== undefined
        ? Array.isArray(body.languages)
          ? body.languages.map(String)
          : null
        : (existing ? (existing.languages ?? null) : defaultLanguages),
    overrides:
      body.overrides !== undefined
        ? (body.overrides && typeof body.overrides === 'object' && !Array.isArray(body.overrides) && Object.keys(body.overrides).length === 0
            ? {}
            : validateProfileOverrides(body.overrides).overrides)
        : existing?.overrides && typeof existing.overrides === 'object' && !Array.isArray(existing.overrides)
          ? existing.overrides
          : {},
    start_urls: startUrls,
    last_opened_at: existing?.last_opened_at ?? null,
  }
}

export function normalizeProxyPayload(body = {}, existing = null) {
  const id = existing?.id ?? (typeof body.id === 'string' ? body.id.trim() : '')
  const host = String(body.host ?? existing?.host ?? '').trim()
  const rawPort = body.port ?? existing?.port
  const port = typeof rawPort === 'number' ? rawPort : Number.parseInt(String(rawPort || ''), 10)
  if (!host) throw new SocialError('invalid-input', 'Proxy host is required')
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new SocialError('invalid-input', 'Proxy port must be an integer between 1 and 65535')
  }
  const kind = String(body.kind || body.scheme || body.protocol || existing?.kind || 'http')
    .trim()
    .toLowerCase()
  const name = String(body.name ?? existing?.name ?? `${host}:${port}`).trim() || `${host}:${port}`
  const rawRotateUrl =
    body.rotate_url !== undefined || body.rotateUrl !== undefined
      ? (body.rotate_url || body.rotateUrl ? String(body.rotate_url || body.rotateUrl).trim() : null)
      : (existing?.rotate_url ?? null)
  if (rawRotateUrl) {
    assertSafeProxyActionUrlSyntax(rawRotateUrl, { label: 'rotate_url' })
  }
  const rawCheckerUrl =
    body.checker_url !== undefined || body.checkerUrl !== undefined
      ? (body.checker_url || body.checkerUrl ? String(body.checker_url || body.checkerUrl).trim() : null)
      : (existing?.checker_url ?? null)
  if (rawCheckerUrl && rawCheckerUrl.includes('://')) {
    assertSafeProxyActionUrlSyntax(rawCheckerUrl, { label: 'checker_url' })
  }
  return {
    id,
    name,
    kind,
    host,
    port,
    username: body.username !== undefined ? (body.username ? String(body.username) : null) : (existing?.username ?? null),
    password: body.password !== undefined ? (body.password ? String(body.password) : null) : (existing?.password ?? null),
    last_country: existing?.last_country ?? null,
    last_ip: existing?.last_ip ?? null,
    last_timezone: existing?.last_timezone ?? null,
    last_location: existing?.last_location ?? null,
    rotate_url: rawRotateUrl,
    checker_url: rawCheckerUrl,
  }
}
