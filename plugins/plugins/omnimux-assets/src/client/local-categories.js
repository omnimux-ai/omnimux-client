/**
 * Canonical client-side local category helpers aligned with the cloud catalog.
 * Zero Node imports so browser bundles and pure unit tests share one source.
 */

export const DEFAULT_CLOUD_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'character', zh: '角色', en: 'Characters', kind: 'cloud' }),
  Object.freeze({ id: 'scene', zh: '场景', en: 'Scenes', kind: 'cloud' }),
  Object.freeze({ id: 'prop', zh: '道具', en: 'Props', kind: 'cloud' }),
  Object.freeze({ id: 'material', zh: '特效素材', en: 'Elements', kind: 'cloud' }),
  Object.freeze({ id: 'style', zh: '风格', en: 'Styles', kind: 'cloud' }),
  Object.freeze({ id: 'audio', zh: '声音', en: 'Audio', kind: 'cloud' }),
  Object.freeze({ id: 'costume', zh: '服饰', en: 'Outfits', kind: 'cloud' }),
  Object.freeze({ id: 'pose', zh: '姿势', en: 'Poses', kind: 'cloud' }),
  Object.freeze({ id: 'accessory', zh: '配饰', en: 'Accessories', kind: 'cloud' }),
  Object.freeze({ id: 'furniture', zh: '家具', en: 'Furniture', kind: 'cloud' }),
  Object.freeze({ id: 'animal', zh: '动物', en: 'Animals', kind: 'cloud' }),
  Object.freeze({ id: 'lighting', zh: '灯光', en: 'Lighting', kind: 'cloud' }),
])

export const BUILT_IN_LOCAL_EXTENSION_CATEGORIES = Object.freeze([
  Object.freeze({ id: 'knowledge', zh: '提示词', en: 'Prompts', kind: 'builtin' }),
])

export const DEFAULT_LOCAL_CATEGORIES = Object.freeze([
  ...DEFAULT_CLOUD_CATEGORIES,
  ...BUILT_IN_LOCAL_EXTENSION_CATEGORIES,
])

export const ASSET_TYPE_KEYS = Object.freeze([
  ...DEFAULT_LOCAL_CATEGORIES.map((category) => category.id),
  'custom',
])

const CLOUD_LABEL_OVERRIDES = Object.freeze({
  material: Object.freeze({ zh: '特效素材', en: 'Elements' }),
  style: Object.freeze({ zh: '风格', en: 'Styles' }),
})

const RESERVED_IDS = new Set([
  'all', '__trash__', 'artifact', 'workspace', 'tmp',
  'constructor', 'prototype', '__proto__', 'tostring', 'valueof', 'hasownproperty',
])
const DEFAULT_CLOUD_MAP = new Map(DEFAULT_CLOUD_CATEGORIES.map((row) => [row.id, row]))

/**
 * Merge Host state categories, live cloud manifest categories, and user custom
 * categories into one deduplicated ordered list matching cloud tab order.
 *
 * @param {Array<any> | null | undefined} stateCategories
 * @param {Array<any> | null | undefined} cloudManifestCategories
 * @param {Array<any> | null | undefined} customCategories
 */
export function mergeLocalCategories(stateCategories, cloudManifestCategories, customCategories) {
  const manifestList = Array.isArray(cloudManifestCategories) ? cloudManifestCategories : []
  const stateList = Array.isArray(stateCategories) ? stateCategories : []
  const customList = Array.isArray(customCategories) ? customCategories : []

  const cloudOut = []
  const seenCloud = new Set()
  const pushCloud = (raw) => {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : ''
    if (!id || RESERVED_IDS.has(id.toLowerCase()) || id === 'knowledge' || id === 'custom' || seenCloud.has(id)) return
    seenCloud.add(id)
    const override = Object.hasOwn(CLOUD_LABEL_OVERRIDES, id) ? CLOUD_LABEL_OVERRIDES[id] : undefined
    const fallback = DEFAULT_CLOUD_MAP.get(id)
    const zh = override?.zh || String(raw?.zh || '').trim() || fallback?.zh || id
    const en = override?.en || String(raw?.en || '').trim() || fallback?.en || zh
    cloudOut.push({ id, zh, en, kind: 'cloud' })
  }

  // Prefer live cloud manifest order when available (may include newly launched gateway categories).
  if (manifestList.length > 0) {
    for (const row of manifestList) pushCloud(row)
    for (const row of stateList) {
      if (row?.kind === 'cloud') pushCloud(row)
    }
    for (const fallback of DEFAULT_CLOUD_CATEGORIES) pushCloud(fallback)
  } else {
    const stateCloud = stateList.filter((row) => row?.kind === 'cloud')
    for (const row of stateCloud) pushCloud(row)
    for (const fallback of DEFAULT_CLOUD_CATEGORIES) pushCloud(fallback)
  }

  const builtinExt = BUILT_IN_LOCAL_EXTENSION_CATEGORIES.map((row) => ({ ...row }))

  const customOut = []
  const seenCustom = new Set()
  const pushCustom = (raw) => {
    const id = typeof raw?.id === 'string' ? raw.id.trim() : ''
    const name = typeof raw?.name === 'string' ? raw.name.trim() : String(raw?.zh || '').trim()
    if (!id || !name || seenCustom.has(id)) return
    seenCustom.add(id)
    customOut.push({
      id,
      name,
      zh: name,
      en: name,
      kind: 'custom',
      ...(raw?.created_at ? { created_at: raw.created_at } : {}),
    })
  }
  for (const row of customList) pushCustom(row)
  for (const row of stateList) {
    if (row?.kind === 'custom') pushCustom(row)
  }

  return [...cloudOut, ...builtinExt, ...customOut]
}

/**
 * Resolve a localized display label for any built-in, synced cloud, or custom category id.
 *
 * @param {string | undefined} typeId
 * @param {Array<any> | null | undefined} categories
 * @param {(key: string) => string} t
 * @returns {string}
 */
export function resolveCategoryLabel(typeId, categories, t) {
  const id = typeof typeId === 'string' ? typeId.trim() : ''
  if (!id) return ''
  const isEn = t?.('cloud.catalog.locale') === 'en'
  const list = Array.isArray(categories) ? categories : []
  const match = list.find((row) => row?.id === id)
  if (match?.kind === 'custom') {
    return match.name || match.zh || id
  }
  const key = `type.${id}`
  const translated = typeof t === 'function' ? t(key) : key
  if (translated && translated !== key) return translated
  if (match) return (isEn ? (match.en || match.zh) : (match.zh || match.en)) || id
  const fallback = DEFAULT_CLOUD_MAP.get(id)
  if (fallback) return isEn ? fallback.en : fallback.zh
  return id
}
