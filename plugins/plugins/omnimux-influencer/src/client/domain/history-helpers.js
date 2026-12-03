/**
 * Pure task record partitioning, multi-view parent-child resolution, safe metadata readers,
 * and shared display naming/time helpers aligned with Asset Library cards.
 */

export const ASSET_NAME_MAX = 40

export const HUMAN_NAME_CATEGORIES = Object.freeze([
  'gender',
  'age',
  'ethnicity_origin_base',
  'aesthetic',
  'hair',
])

export const ANIMAL_NAME_CATEGORIES = Object.freeze([
  'animal_breed',
  'coat_color',
  'coat_pattern',
])

export function taskKey(task) {
  return String(task?.task_id || task?.id || '')
}

/**
 * Truncate string cleanly by UTF-16 code units without splitting surrogate pairs.
 *
 * @param {unknown} value
 * @param {number} [max]
 * @returns {string}
 */
export function clampUtf16Safe(value, max = ASSET_NAME_MAX) {
  const raw = typeof value === 'string' ? value : String(value ?? '')
  const limit = Number.isInteger(max) && max > 0 ? max : 0
  if (!raw || limit <= 0) return ''
  if (raw.length <= limit) return raw
  let out = ''
  for (const ch of raw) {
    if (out.length + ch.length > limit) break
    out += ch
  }
  return out
}

export function cleanRawAssetText(raw) {
  return String(raw ?? '')
    .replace(/[/\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function resolveSelectionTraitLabels(taxonomy, localeLabels, categoryIds, selection, limit, translate = null) {
  if (!selection || typeof selection !== 'object') return []
  const cats = Array.isArray(taxonomy?.categories) ? taxonomy.categories : []
  const labels = []
  for (const catId of categoryIds) {
    const picked = Array.isArray(selection[catId]) ? selection[catId] : []
    if (!picked.length) continue
    const cat = cats.find((c) => c.id === catId)
    for (const optId of picked) {
      const opt = cat?.options?.find((o) => o.id === optId)
      const en = String(opt?.label_en || opt?.label || '').trim()
      if (!en || /^none$/i.test(en)) continue
      const mapped = typeof translate === 'function' ? translate(en) : ((localeLabels && localeLabels[en]) || en)
      const localized = cleanRawAssetText(mapped)
      if (!localized || labels.includes(localized)) continue
      labels.push(localized)
      if (labels.length >= limit) return labels
    }
  }
  return labels
}

/**
 * Build a concise, valid (`<= 40` chars, slash-free) display name for a character task/asset.
 *
 * @param {{
 *   explicitName?: unknown,
 *   meta?: Record<string, any>,
 *   task?: Record<string, any> | null,
 *   taxonomy?: Record<string, any> | null,
 *   localeLabels?: Record<string, string> | null,
 *   t?: ((key: string) => string) | null,
 * }} [params]
 * @returns {string}
 */
export function buildCharacterAssetName({
  explicitName,
  meta = {},
  task = null,
  taxonomy = null,
  localeLabels = null,
  t = null,
} = {}) {
  const tr = typeof t === 'function' ? t : null
  const explicit = clampUtf16Safe(cleanRawAssetText(explicitName), ASSET_NAME_MAX).trim()
  if (explicit) return explicit

  const brief = clampUtf16Safe(cleanRawAssetText(meta?.brief), ASSET_NAME_MAX).trim()
  if (brief) return brief

  const shortTail = String(task?.task_id || '').replace(/^inf_/, '').slice(-6)
  const tier = String(meta?.tier || 'normal')
  const isAnimal = tier === 'cats' || tier === 'dogs'
  const fallbackWord = tr ? tr('Portrait') : '定妆'
  const roleWord = tr ? tr('Character') : '角色'

  if (isAnimal) {
    const prefix = tr ? tr(tier === 'cats' ? 'Cat character' : 'Dog character') : (tier === 'cats' ? '猫咪角色' : '狗狗角色')
    const traits = resolveSelectionTraitLabels(taxonomy, localeLabels, ANIMAL_NAME_CATEGORIES, meta?.selection, 2, tr)
    const raw = traits.length > 0 ? `${prefix} ${traits.join(' ')}` : `${prefix} ${shortTail || fallbackWord}`
    return clampUtf16Safe(cleanRawAssetText(raw), ASSET_NAME_MAX).trim() || prefix
  }

  const traits = resolveSelectionTraitLabels(taxonomy, localeLabels, HUMAN_NAME_CATEGORIES, meta?.selection, 3, tr)
  if (traits.length > 0) {
    return clampUtf16Safe(cleanRawAssetText(`${roleWord} ${traits.join(' ')}`), ASSET_NAME_MAX).trim() || roleWord
  }
  if (meta?.image_mode === 'edit') {
    const editWord = tr ? tr('Reference character') : '参考角色'
    const editTail = tr ? tr('Edit') : '编辑'
    return clampUtf16Safe(cleanRawAssetText(`${editWord} ${shortTail || editTail}`), ASSET_NAME_MAX).trim() || editWord
  }
  return clampUtf16Safe(cleanRawAssetText(`${roleWord} ${shortTail || fallbackWord}`), ASSET_NAME_MAX).trim() || roleWord
}

export function formatHistoryTaskTitle(task, { taxonomy = null, t = null } = {}) {
  const tr = typeof t === 'function' ? t : ((k) => k)
  const meta = parseTaskMeta(task)
  if (['motion', 'replace', 'recreate'].includes(task?.kind)) {
    const promptText = clampUtf16Safe(cleanRawAssetText(meta.prompt || meta.brief || task?.prompt || ''), ASSET_NAME_MAX).trim()
    if (promptText) return promptText
    const fallbackKey = task?.kind === 'recreate'
      ? 'Viral Recreate'
      : task?.kind === 'replace'
        ? 'Character replace'
        : 'Motion video'
    const shortTail = String(taskKey(task)).replace(/^inf_/, '').slice(-6)
    const raw = shortTail ? `${tr(fallbackKey)} ${shortTail}` : tr(fallbackKey)
    return clampUtf16Safe(cleanRawAssetText(raw), ASSET_NAME_MAX).trim() || tr('Motion video')
  }
  return buildCharacterAssetName({ meta, task, taxonomy, t })
}

function parseTimestampMs(input) {
  if (input == null || input === '') return Number.NaN
  if (typeof input === 'number') return Number.isFinite(input) ? input : Number.NaN
  if (input instanceof Date) return input.getTime()
  const numeric = Number(input)
  if (Number.isFinite(numeric) && /^\d+$/.test(String(input).trim())) return numeric
  return Date.parse(String(input))
}

export function formatHistoryTimeAgo(input, t = null, now = Date.now()) {
  const tr = typeof t === 'function' ? t : ((k) => k)
  const time = parseTimestampMs(input)
  if (!Number.isFinite(time)) return '—'
  const diffSec = Math.floor((now - time) / 1000)
  if (diffSec < 60) return tr('Just now')
  if (diffSec < 3600) {
    return String(tr('{{n}} minutes ago')).replaceAll('{{n}}', String(Math.max(1, Math.floor(diffSec / 60))))
  }
  if (diffSec < 86400) {
    return String(tr('{{n}} hours ago')).replaceAll('{{n}}', String(Math.max(1, Math.floor(diffSec / 3600))))
  }
  const days = Math.max(1, Math.floor(diffSec / 86400))
  if (days < 30) {
    return String(tr('{{n}} days ago')).replaceAll('{{n}}', String(days))
  }
  if (days < 365) {
    return String(tr('{{n}} months ago')).replaceAll('{{n}}', String(Math.max(1, Math.floor(days / 30))))
  }
  return String(tr('{{n}} years ago')).replaceAll('{{n}}', String(Math.max(1, Math.floor(days / 365))))
}

export function taskProgressPercent(task) {
  const raw = String(task?.progress ?? '').replace('%', '').trim()
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return 10
  return Math.min(Math.max(parsed, 1), 99)
}

export function isTerminalStatus(status) {
  const s = String(status || '').toUpperCase()
  return ['SUCCESS', 'SUCCEEDED', 'FAILURE', 'FAILED', 'CANCELLED', 'CANCELED'].includes(s)
}

export function isSuccessStatus(task) {
  const s = String(task?.status || '').toUpperCase()
  return s === 'SUCCESS' || s === 'SUCCEEDED'
}

export function parseTaskMeta(task) {
  const raw = task?.properties?.input
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch (err) {
    console.warn('omnimux-influencer: parseTaskMeta failed', err?.message)
    return {}
  }
}

export function parentTaskId(task) {
  if (task?.parent_task_id) return String(task.parent_task_id)
  const meta = parseTaskMeta(task)
  return typeof meta.parent_task_id === 'string' ? meta.parent_task_id : ''
}

export function canDeriveMultiView(task) {
  if (!task || !isSuccessStatus(task)) return false
  if (task.kind !== 'sheet') return false
  const meta = parseTaskMeta(task)
  return meta.image_mode !== 'edit' && meta.image_mode !== 'masked_edit'
}

export function multiViewState(child) {
  if (!child) return 'absent'
  const s = String(child.status || '').toUpperCase()
  if (s === 'SUCCESS' || s === 'SUCCEEDED') return 'ready'
  if (s === 'FAILURE' || s === 'FAILED') return 'failed'
  if (s === 'WAITING' || s === 'QUEUED' || s === 'SUBMITTED' || s === 'NOT_START') return 'queued'
  return 'generating'
}

export function multiViewProgress(child) {
  const parsed = Number.parseInt(String(child?.progress || ''), 10)
  if (!Number.isFinite(parsed)) return 0
  return Math.min(Math.max(parsed, 0), 100)
}

/**
 * Splits flat task list into top-level gallery cards and newest derived multiview child per root.
 */
export function partitionTasks(tasks = []) {
  const roots = []
  const childByParent = new Map()

  for (const task of tasks) {
    const parent = parentTaskId(task)
    if (!parent) {
      roots.push(task)
      continue
    }
    const existing = childByParent.get(parent)
    if (!existing || (task.id || 0) > (existing.id || 0)) {
      childByParent.set(parent, task)
    }
  }

  const rootKeys = new Set(roots.map(taskKey))
  for (const parent of [...childByParent.keys()]) {
    if (!rootKeys.has(parent)) childByParent.delete(parent)
  }

  return { roots, childByParent }
}
