import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { ensureInfluencerDirs } from './paths.js'
import { INFLUENCER_ROLES } from './domain/model-eligibility.js'

const DEFAULT_SITE_ORIGIN = 'https://omnimux.ai'

function normalizeSiteOrigin(raw) {
  const s = String(raw || '').trim()
  if (!s) return DEFAULT_SITE_ORIGIN
  try {
    const u = new URL(s)
    if (u.protocol === 'https:' || u.protocol === 'http:') {
      return u.origin
    }
  } catch (err) {
    console.warn('omnimux-influencer: invalid siteOrigin URL', err?.message)
    return DEFAULT_SITE_ORIGIN
  }
  return DEFAULT_SITE_ORIGIN
}

function emptyRoles() {
  const roles = {}
  for (const role of INFLUENCER_ROLES) {
    roles[role] = { model: '', group: '' }
  }
  return roles
}

function atomicWriteJson(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch (err) {
    console.warn('omnimux-influencer: chmod temp file failed', err?.message)
  }
  renameSync(tmp, filePath)
}

export function createConfigStore(options = {}) {
  const dirs = ensureInfluencerDirs(options)
  const logger = options.logger

  function readRawConfig() {
    if (!existsSync(dirs.configFile)) {
      return { version: 1, siteOrigin: DEFAULT_SITE_ORIGIN, roles: emptyRoles(), updatedAt: null }
    }
    try {
      const parsed = JSON.parse(readFileSync(dirs.configFile, 'utf8'))
      const roles = emptyRoles()
      for (const role of INFLUENCER_ROLES) {
        const src = parsed?.roles?.[role]
        if (src && typeof src === 'object') {
          roles[role] = {
            model: typeof src.model === 'string' ? src.model.trim() : '',
            group: typeof src.group === 'string' ? src.group.trim() : '',
          }
        }
      }
      return {
        version: 1,
        siteOrigin: normalizeSiteOrigin(parsed?.siteOrigin),
        roles,
        updatedAt: parsed?.updatedAt || null,
      }
    } catch (err) {
      logger?.warn?.('omnimux-influencer: failed reading config.json, using defaults', { error: err?.message })
      return { version: 1, siteOrigin: DEFAULT_SITE_ORIGIN, roles: emptyRoles(), updatedAt: null }
    }
  }

  function updateConfig(patch = {}) {
    const current = readRawConfig()
    const next = {
      version: 1,
      siteOrigin: patch.siteOrigin !== undefined ? normalizeSiteOrigin(patch.siteOrigin) : current.siteOrigin,
      roles: { ...current.roles },
      updatedAt: new Date().toISOString(),
    }
    if (patch.roles && typeof patch.roles === 'object') {
      for (const role of INFLUENCER_ROLES) {
        if (!Object.hasOwn(patch.roles, role)) continue
        const entry = patch.roles[role]
        if (entry === null) {
          next.roles[role] = { model: '', group: '' }
        } else if (entry && typeof entry === 'object') {
          next.roles[role] = {
            model: typeof entry.model === 'string' ? entry.model.trim() : current.roles[role].model,
            group: typeof entry.group === 'string' ? entry.group.trim() : '',
          }
        }
      }
    }
    atomicWriteJson(dirs.configFile, next)
    return next
  }

  function resetRoles(roleNames = INFLUENCER_ROLES) {
    const current = readRawConfig()
    const next = {
      ...current,
      roles: { ...current.roles },
      updatedAt: new Date().toISOString(),
    }
    for (const role of roleNames) {
      if (INFLUENCER_ROLES.includes(role)) {
        next.roles[role] = { model: '', group: '' }
      }
    }
    atomicWriteJson(dirs.configFile, next)
    return next
  }

  function listLocalPresets() {
    if (!existsSync(dirs.presetsFile)) return []
    try {
      const parsed = JSON.parse(readFileSync(dirs.presetsFile, 'utf8'))
      return Array.isArray(parsed?.items) ? parsed.items : []
    } catch (err) {
      logger?.warn?.('omnimux-influencer: failed reading local-presets.json', { error: err?.message })
      return []
    }
  }

  function saveLocalPreset(preset) {
    const items = listLocalPresets()
    const now = new Date().toISOString()
    const entry = {
      id: typeof preset.id === 'string' && preset.id.trim() ? preset.id.trim() : `local-${randomUUID().slice(0, 12)}`,
      name: String(preset.name || 'Saved Preset').trim().slice(0, 120),
      tier: String(preset.tier || 'normal'),
      selection: preset.selection && typeof preset.selection === 'object' ? preset.selection : {},
      brief: typeof preset.brief === 'string' ? preset.brief : '',
      previewUrl: typeof preset.previewUrl === 'string' ? preset.previewUrl : '',
      outputPath: typeof preset.outputPath === 'string' ? preset.outputPath : '',
      createdAt: now,
      localOnly: true,
    }
    const nextItems = [entry, ...items.filter((it) => it.id !== entry.id)]
    atomicWriteJson(dirs.presetsFile, { version: 1, items: nextItems, updatedAt: now })
    return entry
  }

  function deleteLocalPreset(id) {
    const items = listLocalPresets()
    const target = String(id || '').trim()
    const nextItems = items.filter((it) => it.id !== target)
    if (nextItems.length === items.length) return false
    atomicWriteJson(dirs.presetsFile, { version: 1, items: nextItems, updatedAt: new Date().toISOString() })
    return true
  }

  return {
    dirs,
    readConfig: readRawConfig,
    updateConfig,
    resetRoles,
    listLocalPresets,
    saveLocalPreset,
    deleteLocalPreset,
  }
}
