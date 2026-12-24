/** One-time migration for legacy OmniMux default permission (`danger-full-access` -> `workspace-write`). */
import { isMap, isSeq, parseDocument } from 'yaml'

export const PERMISSION_ROW = 'permission'
export const PERMISSION_MODULE = '@deepseek-ai/dsh-permission-presets'
export const LEGACY_DEFAULT_PERMISSION = 'danger-full-access'
export const DEFAULT_PERMISSION_PRESET = 'workspace-write'

const JS_CUSTOM_TAGS = [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }]

/**
 * Rewrite top-level `permission` overrides from pre-#992 seeded `danger-full-access`
 * to `workspace-write`, preserving comments and other entries. Skips custom preset
 * tables that omit `workspace-write` and ignores `insert` rows.
 * Returns undefined when no change is needed.
 */
export function migrateLegacyPermissionPatch(text: string): string | undefined {
  const document = parseDocument(text, { customTags: JS_CUSTOM_TAGS })
  if (document.errors[0]) throw document.errors[0]
  if (document.contents === null) return undefined
  if (!isSeq(document.contents)) throw new Error('Profile patch must be a YAML sequence')

  // Merge effective top-level non-insert `permission` presets before rewriting any row,
  // because a later patch entry can replace the preset table without `workspace-write`.
  let effectivePresets: Map<unknown, unknown> | undefined
  const candidateIndexes: number[] = []
  document.contents.items.forEach((item, index) => {
    if (!isMap(item) || item.has('insert')) return
    if (document.getIn([index, 'id']) !== PERMISSION_ROW) return
    const name = document.getIn([index, 'name'])
    if (name && name !== PERMISSION_MODULE) return
    const presets = document.getIn([index, 'config', 'presets'])
    if (isMap(presets)) {
      effectivePresets = new Map()
      for (const pair of presets.items) {
        const keyNode = pair.key as { value?: unknown } | unknown
        const key = keyNode && typeof keyNode === 'object' && 'value' in keyNode ? keyNode.value : keyNode
        const valueNode = pair.value as { value?: unknown } | unknown
        const value = valueNode && typeof valueNode === 'object' && 'value' in valueNode ? valueNode.value : valueNode
        effectivePresets.set(key, value)
      }
    }
    if (document.getIn([index, 'config', 'defaultPreset']) === LEGACY_DEFAULT_PERMISSION) {
      candidateIndexes.push(index)
    }
  })

  if (candidateIndexes.length === 0) return undefined
  if (effectivePresets !== undefined
    && (!effectivePresets.has(DEFAULT_PERMISSION_PRESET) || effectivePresets.get(DEFAULT_PERMISSION_PRESET) == null)) {
    return undefined
  }

  for (const index of candidateIndexes) {
    document.setIn([index, 'config', 'defaultPreset'], DEFAULT_PERMISSION_PRESET)
  }
  return String(document)
}

/**
 * Rewrite an unimported legacy `settings.yaml` entry from `permission.defaultPreset: danger-full-access`
 * to `workspace-write`. Returns undefined when no change is needed.
 */
export function migrateLegacyPermissionSettingsYaml(text: string): string | undefined {
  const document = parseDocument(text, { customTags: JS_CUSTOM_TAGS })
  if (document.errors[0]) throw document.errors[0]
  if (document.contents === null) return undefined
  if (!isMap(document.contents)) throw new Error('Settings document must be a YAML mapping')
  if (document.getIn(['permission', 'defaultPreset']) !== LEGACY_DEFAULT_PERMISSION) return undefined
  const presets = document.getIn(['permission', 'presets'])
  if (isMap(presets) && (!presets.has(DEFAULT_PERMISSION_PRESET) || presets.get(DEFAULT_PERMISSION_PRESET) == null)) {
    return undefined
  }
  document.setIn(['permission', 'defaultPreset'], DEFAULT_PERMISSION_PRESET)
  return String(document)
}
