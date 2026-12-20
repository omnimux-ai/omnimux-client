import { AUTOMATION_PLATFORMS, AUTOMATION_TARGET_TYPES } from '../constants.js'
import { SocialError } from '../errors.js'
import { tiktokWarmupScript } from './scripts/tiktok-warmup.js'

function validateScriptDefinition(def) {
  if (!def || typeof def !== 'object') {
    throw new SocialError('invalid-input', 'Script definition object is required')
  }
  const id = typeof def.id === 'string' ? def.id.trim() : ''
  const name = typeof def.name === 'string' ? def.name.trim() : ''
  const platform = typeof def.platform === 'string' ? def.platform.trim() : ''
  const targetType = typeof def.targetType === 'string' ? def.targetType.trim() : ''

  if (!id || !name) {
    throw new SocialError('invalid-input', 'Script id and name are required')
  }
  if (!AUTOMATION_PLATFORMS.includes(platform)) {
    throw new SocialError('invalid-input', `Unsupported script platform "${platform}"`)
  }
  if (!AUTOMATION_TARGET_TYPES.includes(targetType)) {
    throw new SocialError('invalid-input', `Unsupported script targetType "${targetType}"`)
  }
  if (typeof def.validateParams !== 'function' || typeof def.preflight !== 'function' || typeof def.execute !== 'function') {
    throw new SocialError(
      'invalid-input',
      `Script "${id}" must define validateParams, preflight, and execute functions`,
    )
  }
  return {
    id,
    name,
    platform,
    targetType,
    version: String(def.version || '1.0.0'),
    description: String(def.description || ''),
    tags: Array.isArray(def.tags) ? [...def.tags] : [],
    paramSchema: def.paramSchema ? structuredClone(def.paramSchema) : {},
    validateParams: def.validateParams,
    preflight: def.preflight,
    execute: def.execute,
  }
}

/**
 * In-memory registry of built-in local automation scripts.
 */
export function createScriptRegistry({ initialScripts = [] } = {}) {
  const scripts = new Map()

  function register(definition, { overwrite = false } = {}) {
    const normalized = validateScriptDefinition(definition)
    if (scripts.has(normalized.id) && !overwrite) {
      throw new SocialError('conflict', `脚本已注册：${normalized.id}`, { scriptId: normalized.id })
    }
    scripts.set(normalized.id, normalized)
    return toDescriptor(normalized)
  }

  function toDescriptor(def) {
    return {
      id: def.id,
      name: def.name,
      platform: def.platform,
      targetType: def.targetType,
      version: def.version,
      description: def.description,
      tags: [...def.tags],
      paramSchema: structuredClone(def.paramSchema),
    }
  }

  function list({ platform, targetType, tag } = {}) {
    const out = []
    for (const def of scripts.values()) {
      if (platform && def.platform !== platform) continue
      if (targetType && def.targetType !== targetType) continue
      if (tag && !def.tags.includes(tag)) continue
      out.push(toDescriptor(def))
    }
    return out
  }

  function has(scriptId) {
    return typeof scriptId === 'string' && scripts.has(scriptId.trim())
  }

  function get(scriptId) {
    if (typeof scriptId !== 'string' || !scriptId.trim()) {
      throw new SocialError('invalid-input', 'scriptId is required')
    }
    const found = scripts.get(scriptId.trim())
    if (!found) {
      throw new SocialError('not-found', `自动化脚本不存在：${scriptId}`, { scriptId })
    }
    return found
  }

  for (const scriptDef of initialScripts) {
    register(scriptDef)
  }

  return {
    register,
    list,
    has,
    get,
  }
}

/**
 * Create the default automation script registry pre-populated with built-in Slice 1 scripts.
 */
export function createDefaultScriptRegistry() {
  return createScriptRegistry({
    initialScripts: [tiktokWarmupScript],
  })
}
